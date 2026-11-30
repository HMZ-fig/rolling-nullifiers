"""Verify the PowerPoint against its source inputs and check text/image geometry.

Run: python -B presentation/verify_deck.py [--previews]
--previews writes a full-size PIL reconstruction and a contact sheet to .qa/.
This checks the authored runs and system fonts. It does not invoke PowerPoint.
"""
from __future__ import annotations

import argparse
from functools import lru_cache
from io import BytesIO
from itertools import combinations
import math
import re
import sys
import warnings

sys.dont_write_bytecode = True
from build_deck import (
    ASSETS, DECK, FIGURES, FONTS, FONT_FILES, HIGH, OUT, PNG_DPI, SEGOE, WIDE,
    charmap, embed_notes, load_evidence, make_presentation, read_notes, render_figures,
)
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.enum.text import PP_ALIGN
from pptx.util import Inches


RESOLUTION = 144
EMU_PER_INCH = Inches(1)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def px(emu):
    return emu * RESOLUTION / EMU_PER_INCH


def bounds(shape):
    return shape.left, shape.top, shape.left + shape.width, shape.top + shape.height


def intersects(a, b):
    return all(max(a[axis], b[axis]) < min(a[axis + 2], b[axis + 2]) for axis in (0, 1))


@lru_cache(maxsize=None)
def font_data(face, bold, size):
    path = FONTS / FONT_FILES[(face, bold)]
    return ImageFont.truetype(str(path), size), charmap(face, bold)


def font_runs(paragraph, context):
    for run in paragraph.runs:
        size = round(run.font.size.pt * RESOLUTION / 72)
        font, cmap = font_data(run.font.name, bool(run.font.bold), size)
        missing = {c for c in run.text if not c.isspace() and ord(c) not in cmap}
        require(not missing, f"{context}: unsupported glyphs {sorted(missing)!r} in {run.text!r}")
        require("□" not in run.text and "�" not in run.text, f"{context}: replacement glyph")
        yield run.text, font, f"#{run.font.color.rgb}"


def render_text(shape, context, draw=None):
    """Measure each line using the actual run font, then optionally draw it."""
    frame = shape.text_frame
    paragraphs = frame.paragraphs
    line_heights = [px(p.line_spacing) for p in paragraphs]
    line_stack = sum(line_heights)
    left, top, right, bottom = map(px, bounds(shape))
    require(line_stack <= bottom - top + 1.0,
            f"{context}: text box too short ({line_stack:.1f} > {bottom - top:.1f}) for {shape.text!r}")
    y = (top + bottom - line_stack) / 2
    for line_h, paragraph in zip(line_heights, paragraphs):
        records = list(font_runs(paragraph, context))
        if not records:
            y += line_h
            continue
        advances = [font.getlength(value) for value, font, _ in records]
        width = sum(advances)
        x = left
        if paragraph.alignment == PP_ALIGN.RIGHT:
            x = right - width
        elif paragraph.alignment == PP_ALIGN.CENTER:
            x = (left + right - width) / 2
        boxes = [font.getbbox(value, anchor="ls") for value, font, _ in records]
        ascent = max(-box[1] for box in boxes)
        descent = max(box[3] for box in boxes)
        baseline = y + (line_h + ascent - descent) / 2
        for (value, font, color), advance, box in zip(records, advances, boxes):
            require(x + box[0] >= left - 1.5 and x + box[2] <= right + 1.5,
                    f"{context}: text extends past horizontal bounds: {paragraph.text!r} ({width:.1f}px / {right-left:.1f}px)")
            require(baseline + box[1] >= top - .5 and baseline + box[3] <= bottom + .5,
                    f"{context}: text extends past vertical bounds: {paragraph.text!r}")
            if draw:
                draw.text((x, baseline), value, font=font, fill=color, anchor="ls")
            x += advance
        y += line_h


def compare_regions(ppt, expected, images, preview_dir):
    targets = {number: name for name, (number, _) in FIGURES.items()}
    total_text = 0
    total_shapes = 0
    previews = []
    errors = []
    for number, (slide, authored) in enumerate(zip(ppt.slides, expected.slides), 1):
        shapes = list(slide.shapes)
        total_shapes += len(shapes)
        for shape in shapes:
            left, top, right, bottom = bounds(shape)
            require(0 <= left <= right <= ppt.slide_width and 0 <= top <= bottom <= ppt.slide_height,
                    f"Slide {number}: {shape.name} is outside slide bounds")
        content = [shape for shape in shapes if shape.shape_type in (MSO_SHAPE_TYPE.TEXT_BOX, MSO_SHAPE_TYPE.PICTURE)]
        for a, b in combinations(content, 2):
            if intersects(bounds(a), bounds(b)):
                errors.append(f"Slide {number}: unintended content overlap ({a.name}, {b.name})")
        texts = [shape for shape in content if shape.has_text_frame]
        expected_text = [shape.text for shape in authored.shapes if shape.shape_type == MSO_SHAPE_TYPE.TEXT_BOX]
        require([shape.text for shape in texts] == expected_text,
                f"Slide {number}: displayed text differs from the source-generated deck")
        total_text += len(texts)
        pictures = [shape for shape in content if not shape.has_text_frame]
        require([p.name for p in pictures] == ([targets[number]] if number in targets else []),
                f"Slide {number}: missing, misplaced or extra embedded figure")
        for picture in pictures:
            require(picture.image.blob == images[picture.name], f"Slide {number}: embedded PNG differs from asset")
            with Image.open(BytesIO(picture.image.blob)) as image:
                require(all(abs(dpi - PNG_DPI) < 1 for dpi in image.info["dpi"]), f"{picture.name}: wrong saved DPI")
                require(all(abs(size / (length / EMU_PER_INCH) - PNG_DPI) < 1 for size, length in
                            zip(image.size, (picture.width, picture.height))), f"{picture.name}: wrong effective DPI")
                require(image.mode == "RGBA" and image.getchannel("A").getextrema() == (0, 255),
                        f"{picture.name}: missing alpha channel")
        for shape in texts:
            try:
                render_text(shape, f"Slide {number} {shape.name}")
            except ValueError as error:
                errors.append(str(error))
        if preview_dir and not errors:
            previews.append(render_preview(slide, ppt, number, preview_dir))
    require(not errors, "Text and image layout failures:\n" + "\n".join(errors))
    return total_text, total_shapes, previews


def render_preview(slide, ppt, number, folder):
    img = Image.new("RGB", (round(px(ppt.slide_width)), round(px(ppt.slide_height))),
                    f"#{slide.background.fill.fore_color.rgb}")
    for shape in slide.shapes:
        box = tuple(round(px(n)) for n in bounds(shape))
        draw = ImageDraw.Draw(img)
        if shape.shape_type == MSO_SHAPE_TYPE.TEXT_BOX:
            render_text(shape, f"Slide {number} {shape.name}", draw)
        elif shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
            with Image.open(BytesIO(shape.image.blob)) as source:
                resized = source.resize((box[2] - box[0], box[3] - box[1]), Image.Resampling.LANCZOS)
                img.paste(resized, box[:2], resized)
        else:
            fill = f"#{shape.fill.fore_color.rgb}"
            if shape.auto_shape_type.name == "ROUNDED_RECTANGLE":
                radius = max(1, round(min(shape.width, shape.height) / EMU_PER_INCH * RESOLUTION * .13))
                outline_color = shape.line.color
                outline = f"#{outline_color.rgb}" if outline_color.type is not None else None
                draw.rounded_rectangle(box, radius, fill=fill, outline=outline)
            else:
                draw.rectangle(box, fill=fill)
    output = folder / f"slide-{number:02d}.png"
    img.save(output)
    return output


def contact_sheet(previews, folder):
    width, height, gap, title_h = 640, 360, 15, 25
    cols = 2
    rows = math.ceil(len(previews) / cols)
    sheet = Image.new("RGB", (cols * (width + gap) + gap, rows * (height + title_h + gap) + gap), "#DFE7F4")
    draw = ImageDraw.Draw(sheet)
    font, _ = font_data(SEGOE, True, 14)
    for idx, path in enumerate(previews):
        x = gap + (idx % cols) * (width + gap)
        y = gap + (idx // cols) * (height + title_h + gap)
        draw.text((x, y), f"SLIDE {idx + 1:02d}", font=font, fill="#334155")
        with Image.open(path) as image:
            sheet.paste(image.resize((width, height), Image.Resampling.LANCZOS), (x, y + title_h))
    sheet.save(folder / "contact-sheet.png")


def verify_notes(ppt, expected):
    previous_end = 0
    for number, (slide, authored, notes) in enumerate(zip(ppt.slides, expected.slides, read_notes()), 1):
        _, cue, body = notes
        times = [int(m) * 60 + int(s) for m, s in re.findall(r"(\d+):(\d+)", cue)]
        start, end = times
        require(start == previous_end < end, f"Slide {number}: discontinuous speaker-note timing")
        previous_end = end
        require(slide.has_notes_slide, f"Slide {number}: missing Notes pane")
        frame = slide.notes_slide.notes_text_frame
        require(frame.text == authored.notes_slide.notes_text_frame.text,
                f"Slide {number}: Notes pane differs from the Markdown script")
        require(len(re.findall(r"[\u4e00-\u9fff]", body)) >= 190,
                f"Slide {number}: insufficient Chinese speaker notes")
        require(number == 14 or "转场｜" in body, f"Slide {number}: missing spoken transition")
        for paragraph in frame.paragraphs:
            list(font_runs(paragraph, f"Slide {number} notes"))
    require(15 * 60 <= previous_end <= 20 * 60, "Speaker notes fall outside the requested talk length")
    return f"{previous_end // 60}:{previous_end % 60:02d}"


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--previews", action="store_true", help="write 14 slide previews and one contact sheet")
    args = cli.parse_args()
    evidence = load_evidence()
    with warnings.catch_warnings():
        warnings.filterwarnings("error", message=r"Glyph .* missing from font")
        images = render_figures(evidence)
    for name, rendered in images.items():
        require((ASSETS / name).read_bytes() == rendered,
                f"{name}: file differs from the source-generated figure")
    ppt = Presentation(DECK)
    require(len(ppt.slides) == 14, "Deck must have exactly 14 slides")
    require((ppt.slide_width, ppt.slide_height) == (Inches(WIDE), Inches(HIGH)), "Unexpected slide dimensions")
    require(ppt.slide_width * 9 == ppt.slide_height * 16, "The deck aspect ratio must be 16:9")
    expected = make_presentation(evidence, images)
    embed_notes(expected)
    folder = OUT / ".qa" if args.previews else None
    if folder:
        folder.mkdir(exist_ok=True)
    texts, shapes, previews = compare_regions(ppt, expected, images, folder)
    talk_time = verify_notes(ppt, expected)
    if folder:
        contact_sheet(previews, folder)
    print(f"PASS: 14 slides (16:9), {shapes} in-bounds shapes, {texts} fitting text boxes, no text/image overlaps.")
    print("PASS: 5 embedded transparent 300-DPI figures match source-generated assets.")
    print("PASS: relay JSON SHA-256, Table 5 cross-check, source-generated slide metrics and chart data.")
    print(f"PASS: all Notes panes match the {talk_time} Chinese speaker script. Font glyphs checked.")


if __name__ == "__main__":
    main()

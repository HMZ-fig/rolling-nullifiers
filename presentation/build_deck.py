"""Build the local PowerPoint and its five transparent, 300-DPI figures.

Run with Python 3.10+ on Windows: python -B presentation/build_deck.py
Dependencies: python-pptx, matplotlib, Pillow, and Microsoft YaHei.
The only project evidence read is the manuscript and the sealed relay test JSON.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
from itertools import groupby
import json
import os
from pathlib import Path
import re
import sys


sys.dont_write_bytecode = True
OUT = Path(__file__).resolve().parent
ROOT = OUT.parent
PAPER = ROOT / "v4-pets-accept/paper/PETS-PAPER-V4.md"
RESULTS = ROOT / "v4-pets-accept/system/test/relay-v4-results.json"
ASSETS = OUT / "figures"
DECK = OUT / "Rolling-Nullifiers-Presentation.pptx"
NOTES = OUT / "SPEAKER-NOTES.md"
PNG_DPI = 300
WIDE = 40 / 3
HIGH = 7.5

# Keep Matplotlib's font cache within the requested output tree.
os.environ["MPLCONFIGDIR"] = str(OUT / ".mpl-cache")
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.ft2font import FT2Font
from matplotlib.patches import FancyArrowPatch, FancyBboxPatch
from matplotlib.text import Text
import numpy as np
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Inches, Pt


NAVY = "#0B132B"
WHITE = "#F8FAFC"
INK = "#13213B"
GRAY = "#475569"
MUTED = "#CBD5E1"
LINE = "#D8E1EE"
BLUE = "#2563EB"
GREEN = "#059669"
AMBER = "#D97706"
RED = "#DC2626"
ICE = "#A9C8FF"
MINT = "#6EE7B7"
SAND = "#FCD38C"
PANEL = "#142244"
BLUE_WASH = "#E7EFFD"
GREEN_WASH = "#E3F5ED"
AMBER_WASH = "#FFF2DC"
RED_WASH = "#FCE7E7"
FONTS = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
YAHEI = "Microsoft YaHei"
SEGOE = "Segoe UI"
MONO = "Consolas"
SYMBOL = "Segoe UI Symbol"
FONT_FILES = {
    (YAHEI, False): "msyh.ttc", (YAHEI, True): "msyhbd.ttc",
    (SEGOE, False): "segoeui.ttf", (SEGOE, True): "segoeuib.ttf",
    (MONO, False): "consola.ttf", (MONO, True): "consolab.ttf",
    (SYMBOL, False): "seguisym.ttf", (SYMBOL, True): "seguisym.ttf",
}
CJK = re.compile(r"[\u2e80-\u9fff\uff00-\uffef]")


@lru_cache(maxsize=None)
def charmap(face: str, bold: bool) -> dict[int, int]:
    return FT2Font(str(FONTS / FONT_FILES[(face, bold)])).get_charmap()


def glyph_face(character: str, face: str, bold: bool) -> str:
    preferred = YAHEI if CJK.match(character) else face
    if ord(character) in charmap(preferred, bold):
        return preferred
    for fallback in (SYMBOL, YAHEI, SEGOE):
        if ord(character) in charmap(fallback, bold):
            return fallback
    return preferred


def cells(line: str) -> list[str]:
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def table(paper: str, marker: str) -> list[list[str]]:
    """Read exactly one contiguous Markdown table after its caption."""
    after = paper.split(marker, 1)[1]
    block = re.search(r"(?m)(?:^\|[^\n]*\|\n?)+", after)
    if block is None:
        raise ValueError(f"Missing table after {marker}")
    return [cells(line) for line in block.group().splitlines()[2:]]


def proof_value(paper: str, pattern: str) -> str:
    match = re.search(pattern, paper)
    if match is None:
        raise ValueError(f"Missing manuscript evidence: {pattern}")
    return match.group(1)


def comma(value: int) -> str:
    return f"{value:,}"


@dataclass(frozen=True)
class Profile:
    width: int
    requests: str
    p50: str
    p95: str
    peak_tags: int


@dataclass(frozen=True)
class Evidence:
    relay: dict
    trials: list[list[str]]
    profiles: dict[str, list[Profile]]
    exact: dict[int, int]
    recovery: dict[str, list[str]]
    timed_requests: int
    groth16_calls: int
    statements: str
    active: int
    leaves: str
    depth: str
    quota: str
    edges_accepted: str
    leaks: int

    @property
    def recovery_ratio(self) -> float:
        return float(self.recovery["full"][2]) / float(self.recovery["checkpoint"][2])

    @property
    def retick_seconds(self) -> str:
        return f"{self.relay['retick']['regenerationMs'] / 1000:.2f}"


def load_evidence() -> Evidence:
    paper = PAPER.read_text(encoding="utf-8")
    raw = RESULTS.read_bytes()
    pin = proof_value(paper, r"\| relay-v4-results\.json \| ([0-9a-f]{64}) \|")
    if sha256(raw).hexdigest() != pin:
        raise ValueError("relay-v4-results.json differs from the manuscript SHA-256 pin")
    relay = json.loads(raw)
    trials = table(paper, "**Table 2.**")
    peaks = table(paper, "**Table 4.**")
    profiles = {"Direct Dyadic": [], "Aligned RLN": []}
    for label, rate, p50, p95, _ in table(paper, "**Table 3.**"):
        scheme, width = label.rsplit(" ", 1)
        tag_count = max(int(row[1].replace(",", "")) for row in peaks
                        if row[0].rsplit(" ", 1)[0] == label)
        profiles[scheme].append(Profile(int(width.replace(",", "")), rate, p50, p95, tag_count))
    exact = {}
    for widths, count, _ in table(paper, "**Exact long-horizon optimum.**"):
        if "–" in widths:
            first, last = map(int, widths.split("–"))
            exact.update(dict.fromkeys(range(first, last + 1), int(count)))
        else:
            exact.update(dict.fromkeys(map(int, widths.split(",")), int(count)))
    recovery = {row[0]: row[1:] for row in table(paper, "**Table 6.**")}
    short_crashes = {row[0]: row[1:] for row in table(paper, "**Table 5.**")}
    for crash in relay["crashes"]:
        if crash_values(crash) != short_crashes[crash["interruption"]]:
            raise ValueError("The relay JSON and the manuscript's Table 5 disagree")
    requests = sum(int(row[1].replace(",", "")) for row in trials)
    groth16 = sum(int(row[3].replace(",", "")) for row in trials)
    if f"{comma(requests)} timed HTTPS requests and {comma(groth16)} real Groth16 verifications" not in paper:
        raise ValueError("Timed totals do not match the manuscript's trial rows")
    diff = relay["differential"]
    if not diff["observerBoundary"] or sum(diff["counts"].values()) - diff["counts"]["rotation"] != diff["requests"]:
        raise ValueError("The frozen conformance fixture does not pass its public observer checks")
    proof_value(paper, r"(detect zero relay-originated private tag strings)")
    return Evidence(
        relay, trials, profiles, exact, recovery, requests, groth16,
        proof_value(paper, r"Each profile freezes ([\d,]+) distinct proof statements"),
        int(proof_value(paper, r"benchmark exercises (\d+) active credentials")),
        proof_value(paper, r"registry has ([\d,]+) synthetic leaves"),
        proof_value(paper, r"depth-(\d+) registry has"),
        proof_value(paper, r"The \\\(q=(\d+)\\\) depth"),
        proof_value(paper, r"fixture, aligned admission accepts (\d+) cross-boundary attempts"),
        0,
    )


def crash_values(crash: dict) -> list[str]:
    state = crash["startup"]
    return [str(crash["feedBeforeRestart"]), str(state["pending"]),
            f"{state['pushed']} / {state['deduplicated']}",
            f"{state['reopenMs']:.2f}", f"{state['drainMs']:.2f}",
            str(state["replayed"]), str(state["truncatedBytes"]), str(crash["feedAfterRetry"])]


def dyadic_load(width: int) -> int:
    return 1 + (width - 1).bit_length()


def cut_lower_bound(width: int) -> int:
    load = 1
    while 2**load < width + load:
        load += 1
    return load


def dyadic_labels(tick: int, width: int) -> set[tuple]:
    block, offset = divmod(tick, width)
    return {("block", block)} | {
        ("boundary", block + ((offset >> bit) & 1), bit, offset >> (bit + 1))
        for bit in range(dyadic_load(width) - 1)
    }


def configure_charts() -> None:
    for filename in ("msyh.ttc", "msyhbd.ttc"):
        font = FONTS / filename
        if not font.is_file():
            raise FileNotFoundError(f"Microsoft YaHei is required: {font}")
        font_manager.fontManager.addfont(str(font))
    matplotlib.rcParams.update({
        "font.family": [YAHEI, "DejaVu Sans"], "font.size": 11,
        "text.color": INK, "axes.labelcolor": GRAY, "axes.edgecolor": LINE,
        "xtick.color": GRAY, "ytick.color": GRAY, "axes.unicode_minus": False,
        "mathtext.fontset": "dejavusans", "savefig.dpi": PNG_DPI,
    })


def check_figure_labels(fig, name: str) -> None:
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    for text in fig.findobj(Text):
        if not text.get_visible() or not text.get_text():
            continue
        box = text.get_window_extent(renderer)
        if box.x0 < 0 or box.y0 < 0 or box.x1 > fig.bbox.width or box.y1 > fig.bbox.height:
            raise ValueError(f"{name} has a clipped figure label: {text.get_text()!r}")


def canvas(w: float, h: float):
    fig = plt.figure(figsize=(w, h))
    ax = fig.add_axes([0, 0, 1, 1], xlim=(0, w), ylim=(0, h))
    ax.set_axis_off()
    return fig, ax


def label(ax, x, y, value, size=12, color=INK, *, weight="normal", ha="left"):
    ax.text(x, y, value, color=color, fontsize=size, fontweight=weight, ha=ha, va="center")


def panel(ax, x, y, w, h, color, edge="none", rad=0.08):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle=f"round,pad=0,rounding_size={rad}",
                               facecolor=color, edgecolor=edge, lw=0.8))


def arrow(ax, start, end, color=GRAY):
    ax.add_patch(FancyArrowPatch(start, end, arrowstyle="-|>", mutation_scale=13,
                                 color=color, lw=1.45, shrinkA=0, shrinkB=0))


def figure_boundary(e: Evidence):
    fig, ax = canvas(8.66, 4.58)
    width = e.profiles["Direct Dyadic"][0].width
    earlier, later = width - 1, width
    assert len(dyadic_labels(earlier, width) & dyadic_labels(later, width)) == 1
    x1, cut, x2 = 3.39, 4.31, 5.23
    for y, title, wash, accent in ((2.39, "Fixed-Epoch RLN", RED_WASH, RED),
                                      (0.05, "Rolling Nullifiers", GREEN_WASH, GREEN)):
        panel(ax, .02, y, 8.60, 2.12, "#FFFFFF", LINE)
        label(ax, .24, y + 1.85, title, 15, weight="bold")
        label(ax, 8.36, y + 1.85, "同一凭证 · 同一 lane", 10, GRAY, ha="right")
        if y > 2:
            panel(ax, .37, y + .85, 3.89, .45, BLUE_WASH)
            panel(ax, 4.36, y + .85, 3.89, .45, AMBER_WASH)
            label(ax, .51, y + 1.08, "旧 epoch", 11, BLUE)
            label(ax, 8.08, y + 1.08, "新 epoch", 11, "#92400E", ha="right")
            ax.plot([cut, cut], [y + .58, y + 1.43], color=GRAY, lw=1, ls=(0, (2, 2)))
            label(ax, cut, y + 1.53, "epoch 边界", 9, GRAY, ha="center")
            action = ("接受", "再次接受")
        else:
            panel(ax, .66, y + .92, 4.47, .39, BLUE_WASH)
            panel(ax, 3.48, y + .75, 4.47, .39, GREEN_WASH)
            panel(ax, 3.48, y + .92, 1.65, .22, GREEN, rad=.045)
            label(ax, .83, y + 1.12, rf"$S_{{{earlier}}}$", 12, BLUE)
            label(ax, 7.77, y + .94, rf"$S_{{{later}}}$", 12, GREEN, ha="right")
            label(ax, cut, y + 1.51, "共享覆盖标签", 10, GREEN, ha="center")
            action = ("接受", "同 lane 冲突")
        ax.plot([.38, 8.08], [y + .66, y + .66], color=LINE, lw=.9, zorder=2)
        arrow(ax, (7.63, y + .66), (8.16, y + .66), GRAY)
        for xx, tick, result, color in ((x1, earlier, action[0], BLUE), (x2, later, action[1], accent)):
            ax.scatter([xx], [y + .66], s=45, color=color, edgecolor="white", linewidth=.75, zorder=4)
            label(ax, xx, y + .46, f"tick {tick}", 10, color, weight="bold", ha="center")
            label(ax, xx, y + .20, result, 12, color, weight="bold", ha="center")
        panel(ax, 6.96, y + .15, 1.28, .38, wash)
        if y > 2:
            label(ax, 7.60, y + .34, "跨边界突发", 9.5, RED, ha="center")
        else:
            label(ax, 7.60, y + .34, r"$S_t\cap S_u\ne\varnothing$", 10, GREEN, ha="center")
    return fig


def grid(ax, *, axis="y") -> None:
    ax.set_axisbelow(True)
    ax.grid(axis=axis, color=LINE, lw=.66)
    ax.spines[["top", "right", "left"]].set_visible(False)
    ax.tick_params(length=0, labelsize=9, pad=5)


def figure_covering(e: Evidence):
    fig, design = canvas(11.96, 3.64)
    panel(design, .01, .01, 7.18, 3.59, "#FFFFFF", LINE)
    panel(design, 7.39, .01, 4.55, 3.59, "#FFFFFF", LINE)
    label(design, .22, 3.37, "A   每 tick 最大标签数 K", 12, weight="bold")
    label(design, 7.62, 3.37, "B   小窗口的精确最优值", 12, weight="bold")
    width = e.profiles["Direct Dyadic"][-1].width
    xs = np.arange(2, width + 1)
    ax = fig.add_axes([.068, .20, .480, .60])
    ax.set(xscale="log", yscale="log", xlim=(2, width * 1.35), ylim=(1.45, width * 1.75))
    ax.plot(xs, xs, color=GRAY, lw=1.45, ls=(0, (3, 3)), label="显式逐窗 W")
    ax.step(xs, [dyadic_load(int(x)) for x in xs], where="pre", color=BLUE, lw=2.65,
            label=r"Direct Dyadic  $1+\lceil\log_2 W\rceil$")
    ax.step(xs, [cut_lower_bound(int(x)) for x in xs], where="pre", color=AMBER, lw=1.5,
            ls=(0, (3, 2)), label=r"长时域下界  $2^K\geq W+K$")
    ax.set_xticks([2, 16, 256, 4096, width], ["2", "16", "256", "4,096", comma(width)])
    ax.set_yticks([2, 16, 256, 4096, width], ["2", "16", "256", "4,096", comma(width)])
    grid(ax)
    ax.minorticks_off()
    ax.legend(loc="upper left", frameon=False, fontsize=9, handlelength=2.1, labelspacing=.52)
    label(design, 3.60, .19, "窗口 W（双对数坐标）", 9.5, GRAY, ha="center")
    small = fig.add_axes([.659, .20, .310, .60])
    x = list(e.exact)
    y = [e.exact[i] for i in x]
    small.step(x, y, where="mid", color=BLUE, lw=2, zorder=3)
    small.scatter(x, y, color=BLUE, s=24, edgecolor="white", linewidth=.7, zorder=4)
    small.step(x, [cut_lower_bound(i) for i in x], where="mid", color=AMBER, lw=1.5,
               ls=(0, (3, 2)), zorder=3)
    small.set(xlim=(1.55, 16.5), ylim=(1.6, 5.48))
    small.set_xticks([2, 4, 6, 8, 10, 12, 14, 16])
    small.set_yticks([2, 3, 4, 5])
    grid(small)
    label(design, 9.70, .19, "窗口 W（橙色虚线为长时域下界）", 9.5, GRAY, ha="center")
    return fig


def figure_pipeline(e: Evidence):
    fig, ax = canvas(11.96, 4.56)
    panel(ax, .01, .37, 11.92, 4.13, "#FFFFFF", LINE)
    label(ax, .27, 4.24, "私有入口、权威排序与可信单写者存储", 11, BLUE, weight="bold")
    xs, w = [.27, 4.27, 8.27], 3.38
    y_top, y_bottom, h = 2.60, .75, 1.23
    cards = [
        (0, y_top, "TLS 1.3 Ingress", "客户端钉扎 relay 证书", "提交 raw bytes、nonce 与证明", BLUE, BLUE_WASH),
        (1, y_top, "Bearer + 有界准入", "认证、限长，先占槽后读包体", f"槽满返回 HTTP {e.relay['ingress']['backpressure']}", BLUE, BLUE_WASH),
        (2, y_top, "绑定载荷与权威 tick", "重算 SHA-512 hash-to-field", "核对 tick，签 Ed25519 order ticket", BLUE, BLUE_WASH),
        (2, y_bottom, "BN254 G₂ + Groth16", "预检编码、root、replay 与子群", "验证授权并判定 lane 冲突", BLUE, BLUE_WASH),
        (1, y_bottom, "Atomic WAL Outbox", "同一 WAL 帧写入决定、tags 与 outbox", "同 tick 撤销按 sequence 生效", "#92400E", AMBER_WASH),
        (0, y_bottom, "Idempotent Public Feed", "追加并 fsync，随后 ack outbox", "公开 ID、粗粒度 bucket 与 payload", "#047857", GREEN_WASH),
    ]
    for col, y, title, one, two, accent, wash in cards:
        x = xs[col]
        panel(ax, x, y, w, h, wash)
        label(ax, x + .16, y + .94, title, 14, accent, weight="bold")
        label(ax, x + .16, y + .56, one, 11.3, INK)
        label(ax, x + .16, y + .26, two, 11.3, INK)
    for i in (0, 1):
        arrow(ax, (xs[i] + w + .075, y_top + .61), (xs[i + 1] - .075, y_top + .61), BLUE)
        arrow(ax, (xs[i + 1] - .075, y_bottom + .61), (xs[i] + w + .075, y_bottom + .61), BLUE)
    arrow(ax, (xs[2] + w / 2, y_top - .07), (xs[2] + w / 2, y_bottom + h + .07), BLUE)
    arrow(ax, (xs[0] + .16, .70), (xs[0] + .16, .27), GREEN)
    label(ax, xs[0] + .36, .17, "公开边界 · 只读取已持久化的投影记录", 11, "#047857", weight="bold")
    return fig


def interval(value: str) -> tuple[float, float]:
    return tuple(map(float, value.split(" ± ")))


def figure_performance(e: Evidence):
    fig, layout = canvas(11.96, 3.82)
    sections = [(.00, 3.58, "吞吐 · req/s"), (3.74, 4.16, "端到端延迟 · ms"), (8.06, 3.89, "峰值 live tags")]
    for x, w, title in sections:
        panel(layout, x + .01, .36, w - .02, 3.42, "#FFFFFF", LINE)
        label(layout, x + .20, 3.52, title, 12, weight="bold")
    axes = [fig.add_axes(box) for box in ([.055, .246, .215, .555], [.372, .246, .266, .555],
                                          [.729, .246, .229, .555])]
    t_ax, l_ax, p_ax = axes
    for idx, (scheme, profiles) in enumerate(e.profiles.items()):
        color = (BLUE, GRAY)[idx]
        x = np.arange(len(profiles)) + (-.095, .095)[idx]
        marker = ("o", "s")[idx]
        for ax, attr, style in ((t_ax, "requests", "-"), (l_ax, "p50", "--"), (l_ax, "p95", "-")):
            values, errors = zip(*(interval(getattr(row, attr)) for row in profiles))
            ax.errorbar(x, values, yerr=errors, fmt=marker + style, ms=5, lw=1.5, elinewidth=1.2,
                        capsize=3, color=color, markeredgecolor="white", markeredgewidth=.5, zorder=3)
        heights = [row.peak_tags for row in profiles]
        bars = p_ax.bar(x, heights, width=.16, color=color, zorder=3)
        p_ax.bar_label(bars, labels=[comma(h) for h in heights], padding=3, fontsize=8.4, color=color)
    t_ax.set(ylim=(32, 40.8), yticks=[32, 34, 36, 38, 40])
    l_ax.set(ylim=(75, 300), yticks=[100, 150, 200, 250, 300])
    p_ax.set(ylim=(0, 5200), yticks=[0, 2000, 4000])
    p_ax.set_yticklabels(["0", "2,000", "4,000"])
    widths = [comma(row.width) for row in e.profiles["Direct Dyadic"]]
    for ax in axes:
        ax.set_xlim(-.40, 1.42)
        ax.set_xticks([0, 1], widths)
        grid(ax)
    for metric in ("p95", "p50"):
        endpoint_means = [interval(getattr(profiles[-1], metric))[0] for profiles in e.profiles.values()]
        label(l_ax, 1.24, sum(endpoint_means) / len(endpoint_means), metric, 8.5, GRAY)
    for x, color, marker, scheme in ((.34, BLUE, "o", "Direct Dyadic"), (2.18, GRAY, "s", "Aligned RLN")):
        layout.plot([x, x + .22], [.16, .16], color=color, lw=1.5)
        layout.scatter([x + .11], [.16], marker=marker, color=color, s=20)
        label(layout, x + .30, .16, scheme, 9.5, GRAY)
    label(layout, 11.72, .16, "横轴为 W。误差线为两轮间样本标准差。", 9.5, GRAY, ha="right")
    return fig


def figure_crash(e: Evidence):
    fig, ax = canvas(11.96, 4.63)
    panel(ax, .01, .02, 3.58, 4.56, "#FFFFFF", LINE)
    panel(ax, 3.77, .02, 8.17, 4.56, "#FFFFFF", LINE)
    full = e.recovery["full"]
    label(ax, .22, 4.28, f"恢复 {full[0]} 条已接受记录", 12.5, weight="bold")
    label(ax, .22, 3.98, "Store + Feed reopen（ms）", 10, GRAY)
    for key, y, color, name in (("full", 2.88, BLUE, "完整 WAL replay"),
                                ("checkpoint", 1.80, GREEN, "Checkpoint recovery")):
        _, frames, elapsed, _ = e.recovery[key]
        label(ax, .23, y + .49, name, 11.5, weight="bold")
        label(ax, 3.36, y + .49, elapsed, 13.5, color, weight="bold", ha="right")
        panel(ax, .23, y + .02, 3.09, .27, BLUE_WASH)
        panel(ax, .23, y + .02, 3.09 * float(elapsed) / float(full[2]), .27, color)
        label(ax, .23, y - .20, f"重放 {frames} 个 WAL frames", 9.5, GRAY)
    panel(ax, .23, .34, 3.11, .70, GREEN_WASH)
    label(ax, 1.785, .69, f"打开加速约 {e.recovery_ratio:.0f}×", 15, "#047857", weight="bold", ha="center")
    label(ax, 4.00, 4.28, "三处故障注入 · 重启与重试", 12.5, weight="bold")
    col_x = [4.02, 6.47, 7.25, 8.06, 8.84, 9.58, 10.23, 10.88, 11.55]
    cols = ["中断点", "原\n行数", "启动\nPending", "补发 /\n去重", "Reopen\nms",
            "Drain\nms", "重放\n帧", "截断\nB", "最终\n行数"]
    panel(ax, 3.98, 3.40, 7.73, .63, BLUE_WASH)
    for i, (x, title) in enumerate(zip(col_x, cols)):
        label(ax, x, 3.71, title, 8.4, BLUE, weight="bold", ha="left" if i == 0 else "center")
    names = {"partial": "partial · WAL 半帧", "synced": "synced · WAL 已同步", "afterFeedSync": "afterFeedSync"}
    for i, crash in enumerate(e.relay["crashes"]):
        y = 3.09 - i * .57
        values = [names[crash["interruption"]], *crash_values(crash)]
        for j, (x, value) in enumerate(zip(col_x, values)):
            label(ax, x, y, value, 9.1, INK, ha="left" if j == 0 else "center")
        ax.plot([4.00, 11.69], [y - .27, y - .27], color=LINE, lw=.65)
    for x, title in ((4.00, "重复公开行"), (7.88, "已提交项丢失")):
        panel(ax, x, .34, 3.70, .70, GREEN_WASH)
        label(ax, x + 1.85, .69, "0  " + title, 14, "#047857", weight="bold", ha="center")
    return fig


FIGURES = {
    "fig1_boundary_burst.png": (2, figure_boundary),
    "fig2_covering_scaling.png": (4, figure_covering),
    "fig3_relay_pipeline.png": (6, figure_pipeline),
    "fig4_throughput_scalability.png": (10, figure_performance),
    "fig5_crash_recovery.png": (12, figure_crash),
}


def render_figures(e: Evidence) -> dict[str, bytes]:
    configure_charts()
    images = {}
    for name, (_, draw) in FIGURES.items():
        fig = draw(e)
        check_figure_labels(fig, name)
        buffer = BytesIO()
        fig.savefig(buffer, format="png", dpi=PNG_DPI, transparent=True,
                    metadata={"Title": name, "Software": "Rolling Nullifiers presentation"})
        plt.close(fig)
        images[name] = buffer.getvalue()
    return images


def rgb(hex_color: str) -> RGBColor:
    return RGBColor.from_string(hex_color.removeprefix("#"))


def set_typeface(run, face: str, size: float, color: str, bold: bool) -> None:
    font = run.font
    font.name, font.size, font.bold, font.color.rgb = face, Pt(size), bold, rgb(color)
    props = run._r.get_or_add_rPr()
    props.set("lang", "zh-CN" if face == YAHEI else "en-US")
    east_asian = OxmlElement("a:ea")
    east_asian.set("typeface", YAHEI)
    props.append(east_asian)


def write_lines(frame, value: str, size: float, color: str, bold=False, face=SEGOE,
                align=PP_ALIGN.LEFT, line_spacing=1.13) -> None:
    frame.clear()
    for i, line in enumerate(value.split("\n")):
        paragraph = frame.paragraphs[0] if i == 0 else frame.add_paragraph()
        paragraph.alignment = align
        paragraph.space_before = Pt(0)
        paragraph.space_after = Pt(0)
        paragraph.line_spacing = Pt(size * line_spacing)
        for use_face, chars in groupby(line, lambda c: glyph_face(c, face, bold)):
            run = paragraph.add_run()
            run.text = "".join(chars)
            set_typeface(run, use_face, size, color, bold)


class Deck:
    def __init__(self, photos: dict[str, bytes]):
        self.ppt = Presentation()
        self.ppt.slide_width = Inches(WIDE)
        self.ppt.slide_height = Inches(HIGH)
        self.photos = photos
        props = self.ppt.core_properties
        props.title = "Rolling Nullifiers · 精确的匿名滑动窗口限额"
        props.subject = "PoPETs 2027 研究报告"
        props.author = ""
        props.last_modified_by = ""

    def slide(self, color=WHITE):
        slide = self.ppt.slides.add_slide(self.ppt.slide_layouts[6])
        fill = slide.background.fill
        fill.solid()
        fill.fore_color.rgb = rgb(color)
        self.s = slide
        return slide

    def rect(self, x, y, w, h, fill, *, edge=None, radius=False):
        kind = MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE
        shape = self.s.shapes.add_shape(kind, Inches(x), Inches(y), Inches(w), Inches(h))
        shape.name = f"Panel {shape.shape_id}"
        if radius:
            shape.adjustments[0] = .13
        shape.fill.solid()
        shape.fill.fore_color.rgb = rgb(fill)
        if edge:
            shape.line.color.rgb = rgb(edge)
            shape.line.width = Pt(.75)
        else:
            shape.line.fill.background()
        return shape

    def text(self, x, y, w, h, value, size=16, color=INK, *, bold=False, face=SEGOE,
             align=PP_ALIGN.LEFT, line_spacing=1.13):
        shape = self.s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        shape.name = f"Text {shape.shape_id}"
        frame = shape.text_frame
        frame.auto_size = MSO_AUTO_SIZE.NONE
        frame.word_wrap = False
        frame.vertical_anchor = MSO_ANCHOR.MIDDLE
        frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
        write_lines(frame, value, size, color, bold, face, align, line_spacing)
        return shape

    def image(self, filename, x, y, w):
        shape = self.s.shapes.add_picture(BytesIO(self.photos[filename]), Inches(x), Inches(y), width=Inches(w))
        shape.name = filename
        return shape

    def header(self, kicker, title, subtitle, *, dark=False):
        self.slide(NAVY if dark else WHITE)
        self.rect(.69, .57, .25, .045, MINT if dark else BLUE)
        self.text(1.08, .48, 11.55, .22, kicker, 11, ICE if dark else BLUE, bold=True)
        self.text(.69, .80, 11.95, .58, title, 32, WHITE if dark else INK, bold=True)
        self.text(.71, 1.46, 11.92, .32, subtitle, 14, MUTED if dark else GRAY)

    def footer(self, number, takeaway, reference, *, dark=False):
        self.rect(.69, 6.63, 11.95, .43, PANEL if dark else BLUE_WASH, radius=True)
        self.rect(.69, 6.63, .045, .43, MINT if dark else BLUE)
        self.text(.86, 6.68, 11.54, .31, takeaway, 12.5, WHITE if dark else INK, bold=True)
        self.text(.70, 7.17, 10.9, .18, reference, 8.8, MUTED if dark else GRAY)
        self.text(11.78, 7.15, .84, .21, f"{number:02d} / 14", 9, ICE if dark else BLUE,
                  face=MONO, align=PP_ALIGN.RIGHT)

    def metric(self, x, y, w, value, caption, *, accent=BLUE, dark=False, size=29):
        self.rect(x, y, w, 1.14, PANEL if dark else "#FFFFFF", edge="#2A3D66" if dark else LINE, radius=True)
        self.text(x + .17, y + .15, w - .34, .49, value, size, accent, bold=True)
        self.text(x + .17, y + .73, w - .34, .24, caption, 11, MUTED if dark else GRAY)


def make_presentation(e: Evidence, photos: dict[str, bytes]) -> Presentation:
    d = Deck(photos)
    diff = e.relay["differential"]
    rev = e.relay["revocation"]
    ingress = e.relay["ingress"]
    active_before = e.active
    probes = comma(diff["checkedTagEncodings"])
    rows = comma(diff["acceptedFeedRows"])
    wide = e.profiles["Direct Dyadic"][-1]
    narrow = e.profiles["Direct Dyadic"][0]
    direct_short, direct_wide = comma(narrow.width), comma(wide.width)
    ckp = e.recovery["checkpoint"]

    # 01 · Cover
    d.slide(NAVY)
    d.rect(.70, .62, .38, .055, MINT)
    d.text(1.23, .51, 6.9, .27, "PoPETs 2027 Ready", 13, MINT, bold=True)
    d.text(.70, 1.21, 8.40, 1.05, "Rolling Nullifiers", 53, WHITE, bold=True)
    d.text(.74, 2.42, 8.34, .69, "精确的匿名滑动窗口限额", 34, WHITE, bold=True)
    d.text(.76, 3.42, 8.21, .75, "不揭示举报者身份，如何为任意连续\nW 个 tick 严格限流？", 21, MUTED)
    d.rect(9.29, 1.25, 3.32, 3.26, PANEL, edge="#2A3D66", radius=True)
    d.text(9.51, 1.53, 2.88, .27, "SLIDING WINDOW", 12, ICE, bold=True)
    d.rect(9.52, 2.08, 1.92, .53, "#305FA7", radius=True)
    d.rect(10.40, 2.77, 1.97, .53, "#166B61", radius=True)
    d.rect(10.40, 2.08, 1.04, .53, "#188879", radius=True)
    d.rect(10.40, 2.61, 1.04, .16, "#188879")
    d.text(9.68, 2.18, .60, .30, "Sₜ", 17, WHITE, bold=True)
    d.text(11.63, 2.88, .53, .29, "Sᵤ", 17, WHITE, bold=True)
    d.text(9.52, 3.63, 2.82, .43, "Sₜ ∩ Sᵤ ≠ ∅", 22, MINT, bold=True)
    for x, value, caption, color in (
        (.70, comma(e.groth16_calls), "真实 Groth16 验证", ICE),
        (3.73, comma(e.timed_requests), "连续 HTTPS 请求", ICE),
        (6.76, f"{e.leaks}/{probes}", "候选 tag 编码命中", MINT),
        (9.79, f"{ckp[2]} ms", "Checkpoint 打开耗时", MINT),
    ):
        d.metric(x, 5.62, 2.83, value, caption, accent=color, dark=True, size=26)
    d.text(.71, 7.12, 10.9, .21, "Direct Dyadic 与机密举报 Relay · 论文 §5，表 6", 10, MUTED)
    d.text(11.78, 7.12, .84, .21, "01 / 14", 9, ICE, face=MONO, align=PP_ALIGN.RIGHT)

    # 02 · Boundary burst
    d.header("动机 / FIXED-EPOCH RLN", "两个相邻 tick 就能用掉两轮额度",
             "机密举报入口需要拦下集中刷单，同时保护合格举报者的身份。")
    d.image("fig1_boundary_burst.png", .69, 1.91, 8.65)
    d.rect(9.56, 1.96, 3.08, 4.44, "#FFFFFF", edge=LINE, radius=True)
    d.text(9.80, 2.20, 2.59, .26, f"实测 · W = {direct_short}", 12, BLUE, bold=True)
    d.text(9.80, 2.60, 2.62, .66, e.edges_accepted, 39, RED, bold=True)
    d.text(9.80, 3.34, 2.61, .83, "条跨边界尝试\nAligned RLN 接受\nDirect Dyadic 拒绝", 15, INK)
    d.rect(9.80, 4.41, 2.59, .012, LINE)
    d.text(9.80, 4.68, 2.60, .32, "Rolling 的判定", 15, "#047857", bold=True)
    d.text(9.80, 5.10, 2.58, .83, "同一 seed、scope、lane\n的窗内复用必定命中\n至少一个活跃 tag。", 13, GRAY)
    d.footer(2, "任意滑动窗口都生效，跨过对齐边界也无法提前刷新额度。", "论文 §2、§5.2 · 左图为单 lane 示意，右侧为每个匹配历史的实测差异")

    # 03 · Security target and model
    d.header("安全目标 / THREAT MODEL", "匿名、严格限额和低开销，缺一不可",
             "配额主体是已注册 seed，作用域为 scope。顺序由权威 tick 和 sequence 确定。", dark=True)
    goals = [
        ("匿名资格", "Anonymity", "证明活跃 registry 的成员资格。\nseed 与 lane 留在私有见证中。", ICE),
        ("严格滑动上限", "Exact sliding cap", "每个 (t − W, t] 最多接受 q 次。\n同 tick 由 sequence 打破平局。", MINT),
        ("次线性标签开销", "Sublinear cost", "给定 tick、lane 和 root 即可预证。\n每次提交的标签数随 W 对数增长。", SAND),
    ]
    for x, (title, english, body, color) in zip((.69, 4.73, 8.77), goals):
        d.rect(x, 2.02, 3.87, 2.18, PANEL, edge="#2A3D66", radius=True)
        d.text(x + .22, 2.24, 3.43, .25, english, 12, color, bold=True)
        d.text(x + .22, 2.60, 3.43, .46, title, 23, WHITE, bold=True)
        d.text(x + .22, 3.27, 3.43, .60, body, 13.2, MUTED)
    for x, title, details in (
        (.70, "主动提交者", "可用开放凭证、提交改造或重放的请求，并安排并发。\n权威时钟、注册表和私有状态受信。"),
        (6.78, "公开 Feed 观察者", "看到粗粒度时间桶、行序、发布时间与载荷。\n接受集合匹配的不可链接性另有明确的观察前提。"),
    ):
        d.rect(x, 4.54, 5.83, .012, "#31446C")
        d.text(x, 4.74, 5.81, .34, title, 17, WHITE, bold=True)
        d.text(x, 5.24, 5.81, .68, details, 14, MUTED)
    d.footer(3, "先界定谁能看到什么，再谈匿名与限流的保证。", "论文 §2、§3.3–3.4 · 保护凭证不会被腐化", dark=True)

    # 04 · Tight bound
    d.header("数学核心 / LOCAL COVER THEOREM", "检测所有窗内冲突只需 Θ(log W) 个标签",
             "同一 seed、scope 和 lane 的覆盖条件为 Sₜ ∩ Sᵤ ≠ ∅ ⇔ |t − u| < W。")
    d.image("fig2_covering_scaling.png", .69, 1.91, 11.95)
    for x, w, title, body in (
        (.70, 3.17, "同一 block", "所有 tick 共享 block 标签"),
        (3.99, 4.08, "相邻 block", "左偏移 x > 右偏移 y 时共享最高不同位标签"),
        (8.20, 4.42, "全局下界", "所有边界共同消耗每个 tick 的标签预算"),
    ):
        d.rect(x, 5.71, w, .66, "#FFFFFF", edge=LINE, radius=True)
        d.text(x + .15, 5.77, w - .30, .22, title, 11.5, BLUE, bold=True)
        d.text(x + .15, 6.02, w - .30, .22, body, 11.5, GRAY)
    d.footer(4, f"精确长时域最优值已确定至 W = {max(e.exact)}。一般宽度的上下界最多差一个标签。",
             "论文 §2、附录 A · 显式 W 标签为参照，有限证书补齐小窗口下界")

    # 05 · Cryptographic authorization
    d.header("协议 / GROTH16 授权关系", "一份证明绑定成员资格、lane 与消息",
             "证明可在已知 tick、lane 和 registry snapshot 后提前生成。")
    d.rect(.70, 1.99, 11.93, 1.06, BLUE_WASH, radius=True)
    d.text(.93, 2.17, 7.23, .54, "τᵢ = Fₛ(scope, lane, L(t)ᵢ)", 26, BLUE, bold=True)
    d.text(8.47, 2.18, 3.89, .52, "Poseidon key-then-tag\nBN254 标量域", 12, GRAY)
    columns = [
        (.70, "私有见证", f"seed、salt、私有 lane、Merkle opening\n深度 {e.depth} 的 Poseidon Merkle Tree",
         f"{e.leaves} 个叶位"),
        (6.80, "证明公开输入 · 仅 Relay 可见", "有序 tag 向量、root、tick、scope、m\n电路验证成员资格、标签日程与派生式",
         "Groth16 / BN254"),
    ]
    for x, title, lines, badge in columns:
        d.rect(x, 3.26, 5.82, 2.03, "#FFFFFF", edge=LINE, radius=True)
        d.text(x + .21, 3.43, 5.38, .34, title, 18, INK, bold=True)
        d.text(x + .21, 3.98, 5.37, .58, lines, 14.5, GRAY)
        d.text(x + .21, 4.78, 5.38, .28, badge, 13, BLUE, bold=True)
    d.text(.73, 5.64, 11.88, .56, "Relay 从 raw message 与 nonce 重算 SHA-512 hash-to-field，\n随后核对权威 tick、签 Ed25519 order ticket，并私下返回处理回执。", 15, INK)
    d.footer(5, "若窗内接受超过 q 次，必有两个接受复用同一 lane，产生可检出的冲突。", "论文 §3.1–3.3 · Ed25519 签的是排序票据，私有回执对应已处理请求")

    # 06 · End-to-end system
    d.header("系统 / CONFIDENTIAL REPORTING RELAY", "私有请求经过单写者提交，公开面只收投影",
             "入口凭证控制访问，Groth16 控制授权，WAL 决定哪些内容可以发布。")
    d.image("fig3_relay_pipeline.png", .69, 1.91, 11.96)
    d.footer(6, "接受、rate keys 与待发布项一起持久化。Feed 同步后才确认 outbox。", "论文 §3.1–3.2、图 1 · 同一 tick 内，签名顺序确定撤销何时生效")

    # 07 · Engineering failure modes
    d.header("工程 / FAILURE MODES", "三个故障场景，三个可检验的约束",
             "准入、恢复和可观测性各用一道独立机制收紧边界。")
    cards = [
        ("慢上传占满入口", f"HTTP {ingress['backpressure']}", f"准入槽满时立即拒绝新请求。\n封存探针触发 {ingress['groth16']} 次 Groth16，\n签名调用也为 {ingress['orderSignatures']}。", BLUE, BLUE_WASH, "503 Backpressure"),
        ("崩溃重复发布", "WAL Outbox", "接受决定与发布意图同帧落盘。\n重启按 publicId 对账并补发，\n或确认已有的持久行。", "#92400E", AMBER_WASH, "Idempotent feed"),
        ("诊断暴露内部状态", "Projected Feed", "公开行按白名单投影。\ninspect() 返回 Deep-Frozen 快照，\n内层对象也不能改写运行状态。", "#047857", GREEN_WASH, "Deep-Frozen inspect()"),
    ]
    for x, (risk, mechanism, detail, accent, wash, tag) in zip((.69, 4.73, 8.77), cards):
        d.rect(x, 2.05, 3.87, 4.15, "#FFFFFF", edge=LINE, radius=True)
        d.rect(x + .17, 2.26, 3.53, .47, wash, radius=True)
        d.text(x + .31, 2.35, 3.25, .25, risk, 13, accent, bold=True)
        d.text(x + .21, 3.04, 3.48, .50, mechanism, 23, INK, bold=True)
        d.text(x + .21, 3.85, 3.47, 1.15, detail, 15.5, GRAY, line_spacing=1.30)
        d.rect(x + .21, 5.32, 3.45, .013, LINE)
        d.text(x + .21, 5.57, 3.45, .26, tag, 11, accent, bold=True)
    d.footer(7, "过载在读包体和证明验证之前被挡住，提交之后的发布由持久状态驱动。", "论文 §3、§5.1 · 封存 JSON ingress、immutable、crashes")

    # 08 · Revocation and public feed
    d.header("安全边界 / REVOCATION & PROJECTION", "旧 root 在同一 tick 内立即失效",
             "签名轮换推进 sequence 并保留活跃 rate keys。公开输出继续只含三个字段。")
    d.rect(.69, 1.99, 6.39, 4.40, "#FFFFFF", edge=LINE, radius=True)
    d.rect(7.29, 1.99, 5.35, 4.40, "#FFFFFF", edge=LINE, radius=True)
    d.text(.91, 2.19, 5.92, .33, f"Registry 轮换 · tick {rev['tick']}", 17, BLUE, bold=True)
    d.text(.91, 2.68, 5.93, .71, f"{active_before} → {rev['postRemovalMemberCount']}", 39, INK, bold=True)
    d.text(.94, 3.47, 5.88, .31, f"移除一位成员，沿 {e.depth} 层 Merkle 路径更新根。", 14.5, GRAY)
    d.rect(.91, 4.00, 5.94, .012, LINE)
    for y, left, right, color in (
        (4.19, "较早顺序 · 旧 root", "ACCEPTED", "#047857"),
        (4.83, "签名轮换后 · 旧 root", rev["revoked"], RED),
        (5.47, "签名轮换后 · 保留成员的新证明", rev["retainedMember"], "#047857"),
    ):
        d.text(.94, y, 3.38, .33, left, 13, INK)
        d.text(4.43, y, 2.36, .33, right, 12, color, bold=True, face=MONO, align=PP_ALIGN.RIGHT)
    d.text(7.52, 2.19, 4.88, .33, "公开 Feed 字段", 17, "#047857", bold=True)
    for y, key, meaning in ((2.80, "publicId", "随机、不透明的公开 ID"),
                            (3.43, "coarseWindowBucket", "粗粒度时间桶"),
                            (4.06, "payload", "获准消息的 Base64")):
        d.rect(7.50, y, 4.91, .48, GREEN_WASH, radius=True)
        d.text(7.64, y + .10, 2.31, .28, key, 12.5, "#047857", face=MONO, bold=True)
        d.text(10.02, y + .10, 2.22, .28, meaning, 12, INK)
    d.text(7.54, 4.98, 4.82, .64, f"{e.leaks} / {probes}", 33, "#047857", bold=True)
    d.text(7.57, 5.76, 4.78, .28, "候选 tag 编码命中数（封存 fixture）", 12, GRAY)
    d.footer(8, "同 tick 撤销通过 root 与 sequence 生效，无需清空历史限流状态。", "论文 §3.2、§5.2 · 封存 JSON revocation、differential")

    # 09 · Methodology
    d.header("实验 / CONTINUOUS HTTPS", "八段连续历史保留真实 Relay 状态",
             "两轮平衡顺序实验匹配 actors、tick waves、消息、nonce 与到达计划。", dark=True)
    for x, value, caption in (
        (.69, comma(e.timed_requests), "计时 HTTPS 请求"),
        (4.73, comma(e.groth16_calls), "真实 Groth16 验证"),
        (8.77, e.statements, "每 profile 不同证明语句"),
    ):
        d.metric(x, 2.05, 3.87, value, caption, dark=True, accent=ICE, size=30)
    d.text(.71, 3.57, 10.7, .35, "按表 2 的实际运行顺序", 16, WHITE, bold=True)
    for i in range(2):
        y = 4.06 + .66 * i
        trial_rows = e.trials[i * 4:(i + 1) * 4]
        d.text(.72, y + .11, .65, .28, f"R{i + 1}", 13, ICE, bold=True, face=MONO)
        for col, trial in enumerate(trial_rows):
            scheme, width, _ = trial[0].rsplit(" ", 2)
            x = 1.45 + col * 2.80
            d.rect(x, y, 2.58, .51, PANEL, edge="#31446C", radius=True)
            caption = ("Dyadic" if scheme == "Direct Dyadic" else "Aligned") + f" · {width}"
            d.text(x + .12, y + .11, 2.34, .27, caption, 13, MINT if scheme == "Direct Dyadic" else MUTED,
                   align=PP_ALIGN.CENTER, bold=True)
    d.text(.72, 5.62, 11.90, .64, f"每段历史有 {e.active} 个活跃凭证，来自 {e.leaves} 叶 registry，配额 q = {e.quota}。\n接受延迟计至 feed 持久化与 outbox 确认，客户端证明准备另计。", 14, MUTED)
    d.footer(9, "同一历史持续累积 WAL、Feed 与活跃状态，重跑使用独立存储。",
             "论文 §5.1、表 2 · 合成负载，经本机 TLS loopback 测量", dark=True)

    # 10 · Quantitative evaluation
    rounded_rate = round(interval(wide.requests)[0])
    d.header("结果 / PERFORMANCE & STATE", f"窗口扩至 {direct_wide} tick，吞吐均值仍约 {rounded_rate} req/s",
             "经过持久发布的本机 HTTPS 实测。两轮样本允许比较量级，也能看到运行间波动。")
    d.image("fig4_throughput_scalability.png", .69, 1.90, 11.96)
    for x, value, detail, color in (
        (.71, f"{wide.requests} req/s", f"Direct Dyadic · W = {direct_wide}", BLUE),
        (5.31, comma(wide.peak_tags), "同一 profile 的峰值 live tags", "#047857"),
        (9.30, f"{dyadic_load(narrow.width)} → {dyadic_load(wide.width)}", "每份证明的 tag 数", "#92400E"),
    ):
        d.text(x, 5.77, 3.97 if x < 9 else 3.30, .36, value, 21, color, bold=True)
        d.text(x, 6.17, 3.97 if x < 9 else 3.30, .23, detail, 10.8, GRAY)
    d.footer(10, "证明 tag 数满足对数上界，实测 live tags 峰值还取决于负载与窗口内密度。",
             "论文表 3–4 · 吞吐与 E2E 延迟为两轮均值 ± 样本 SD，live tags 取峰值")

    # 11 · Model comparison and field-level audit
    d.header("验证 / CONFORMANCE & PRIVACY", "全部混合请求都与 lane-aware FIFO 一致",
             "参考模型检查语义，HTTPS Relay 则执行真实证明验证与持久发布。")
    for x, value, caption, color in (
        (.69, f"{diff['agreement']}/{diff['requests']}", "逐请求决策一致", BLUE),
        (4.73, rows, "逐行核对的公开记录", BLUE),
        (8.77, f"{e.leaks}/{probes}", "候选 tag 编码命中数", "#047857"),
    ):
        d.metric(x, 2.03, 3.87, value, caption, accent=color, size=30)
    for x, t, l1, l2 in (
        (.70, "语义对照", f"仅看总容量的 FIFO 会放过 {diff['capacityOnlyWouldPermitLaneConflicts']} 次同 lane 冲突。",
         "另测 G₂ 子群、消息绑定、撤销与精确 TTL。"),
        (6.78, "公开投影审计", "核对白名单 schema、随机 ID 和预期载荷。",
         "公开面隐私结论限定在该 fixture 与观察模型。"),
    ):
        d.rect(x, 3.51, 5.85, .013, LINE)
        d.text(x, 3.75, 5.78, .43, t, 21, INK, bold=True)
        d.text(x, 4.41, 5.80, .86, l1 + "\n" + l2, 14, GRAY, line_spacing=1.35)
    d.rect(.69, 5.66, 11.95, .54, GREEN_WASH, radius=True)
    d.text(.89, 5.77, 11.56, .32, "实测：Direct Dyadic 与 Aligned RLN 经 HTTPS。模型对照：明文 FIFO 与归档 HMAC 重签发。", 13, "#047857")
    d.footer(11, "每次尝试按所选 lane 判定，尚有其他可用 lane 时同 lane 仍会冲突。", "论文 §5.2–5.3、附录 C · 封存 JSON differential")

    # 12 · Fault tolerance
    d.header("恢复 / CRASH CONSISTENCY", f"Checkpoint 将打开耗时从 {e.recovery['full'][2]} ms 降至 {ckp[2]} ms",
             "同一长历史对比完整回放与 checkpoint。短测试另覆盖三个不同的进程中断点。")
    d.image("fig5_crash_recovery.png", .69, 1.89, 11.96)
    d.footer(12, "同步后的数据可补发，已同步的公开行可去重。条件为单写者与可信本地存储。",
             "论文表 5–6 · 左图计 store + feed reopen，排除进程启动、曲线初始化和 outbox drain")

    # 13 · Scope and follow-up research
    d.header("边界 / CLAIMS & LIMITS", "真实部署仍需解决流量泄露与跨 Relay 一致性",
             "当前证明和测量各有边界。已验证的局部语义可为后续扩展提供基线。")
    for x, title, accent, wash, lines in (
        (.69, "已经成立", "#047857", GREEN_WASH, "精确 tick 窗口限额和对数标签。\n匹配元数据下的接受视图隐私。\n单写者进程崩溃后的幂等发布。"),
        (4.73, "仍然可见或受信", "#92400E", AMBER_WASH, "公开时序、行序、bucket 和载荷。\n可信 registrar、sequencer 与本地盘。\n本机 TLS 和 Groth16 开发密钥。"),
        (8.77, "下一步研究", BLUE, BLUE_WASH, "多 Relay 排序、持久化与复制。\n广域匿名传输和实际时钟误差。\n后量子授权及其 prover 开销。"),
    ):
        d.rect(x, 2.03, 3.87, 2.65, "#FFFFFF", edge=LINE, radius=True)
        d.rect(x + .16, 2.22, 3.55, .49, wash, radius=True)
        d.text(x + .30, 2.29, 3.27, .33, title, 16, accent, bold=True)
        d.text(x + .20, 3.03, 3.48, 1.30, lines, 14, GRAY, line_spacing=1.55)
    d.rect(.70, 5.01, 11.93, 1.24, "#FFFFFF", edge=LINE, radius=True)
    d.text(.91, 5.25, 2.92, .61, f"≈ {e.retick_seconds} s", 34, AMBER, bold=True)
    d.text(4.04, 5.25, 8.28, .61, "一次客户端 retick 重新证明的观察。\n这项开销单独记录，服务端吞吐与端到端计时使用预生成证明。", 14, INK)
    d.footer(13, "保密入口隐藏私有包体，公开时序与真实网络观察仍需独立评估。", "论文 §5.2、§6 · 封存 JSON retick.regenerationMs")

    # 14 · Closing and reproducibility
    d.header("结论 / OPEN SCIENCE", "用可预证的标签执行精确匿名限额",
             "Rolling Nullifiers 将窗口语义、可部署原型和可复核证据放在同一条链路上。", dark=True)
    for y, concept, explain, color in (
        (2.06, "窗口语义", "同 seed、scope、lane 的窗内复用必有共享标签。", ICE),
        (3.00, "开销上界", "Direct Dyadic 实现 Θ(log W)，长时域下界同阶。", SAND),
        (3.94, "公开边界", "只发布已持久化的投影行，WAL Outbox 支持进程崩溃恢复。", MINT),
    ):
        d.rect(.71, y, 11.91, .72, PANEL, edge="#2A3D66", radius=True)
        d.rect(.71, y, .045, .72, color)
        d.text(.92, y + .16, 2.23, .39, concept, 19, color, bold=True)
        d.text(3.27, y + .18, 9.04, .35, explain, 16, WHITE)
    d.text(.72, 5.11, 11.81, .31, "Artifact Reproducibility", 17, MINT, bold=True)
    d.text(.72, 5.58, 11.81, .63, "冻结 proof pools、测量、cover 证书与 wire vectors。\n用 SHA-256 输入钉扎与独立检查器离线核验，重放环境记录依赖版本。", 15, MUTED)
    d.footer(14, "可独立核对数学证书、协议字节与 Relay 的封存测量。",
             "论文 Open Science、附录 A、C、D · PoPETs 2027", dark=True)
    return d.ppt


def read_notes() -> list[tuple[str, str, str]]:
    sections = re.split(r"(?m)^## (\d{2}) (.+)\n", NOTES.read_text(encoding="utf-8"))[1:]
    result = []
    for number, title, body in zip(sections[::3], sections[1::3], sections[2::3]):
        match = re.search(r"^(\d\d:\d\d–\d\d:\d\d)\n\n(.+)$", body.strip(), re.S)
        if match is None or int(number) != len(result) + 1:
            raise ValueError(f"Invalid speaker notes heading or time cue for slide {number}")
        result.append((title, match[1], match[2]))
    return result


def embed_notes(ppt: Presentation) -> None:
    notes = read_notes()
    if len(notes) != len(ppt.slides):
        raise ValueError("Slide and notes counts differ")
    for slide, (title, cue, body) in zip(ppt.slides, notes):
        frame = slide.notes_slide.notes_text_frame
        write_lines(frame, f"{title}\n{cue}\n\n{body}", 11, INK, line_spacing=1.2)


def main() -> None:
    evidence = load_evidence()
    images = render_figures(evidence)
    ppt = make_presentation(evidence, images)
    embed_notes(ppt)
    ASSETS.mkdir(exist_ok=True)
    for name, image in images.items():
        (ASSETS / name).write_bytes(image)
    ppt.save(DECK)
    print(f"Built {DECK.name}, {len(ppt.slides)} slides, {len(images)} {PNG_DPI}-DPI figures.")


if __name__ == "__main__":
    main()

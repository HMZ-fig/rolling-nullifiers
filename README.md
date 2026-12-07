# Fixed Equality Labels for Exact Rolling Rate Limits

Release `v51` — paper, standalone LaTeX source, and reproducible evaluation artifact.

## Contents

- [`rolling-csf.pdf`](rolling-csf.pdf) — Paper PDF (canonical deterministic `pdfLaTeX` build).
- [`tex-source/`](tex-source/) — Standalone 3-engine verified LaTeX source (`pdflatex`, `xelatex`, `lualatex`); see [`tex-source/BUILD.txt`](tex-source/BUILD.txt).
- [`rolling-csf-supplement.tar.gz`](rolling-csf-supplement.tar.gz) — Reproducible evaluation artifact (tracked via Git LFS and also attached directly to [GitHub Release `v51`](https://github.com/HMZ-fig/rolling-nullifiers/releases/tag/v51)).
- [`SUBMISSION-SHA256SUMS.txt`](SUBMISSION-SHA256SUMS.txt) — SHA-256 checksum manifest covering the PDF, supplement tarball, and all `tex-source/` files.

## Verification

After cloning (with `git lfs pull` for the supplement tarball) or downloading the assets from [GitHub Release `v51`](https://github.com/HMZ-fig/rolling-nullifiers/releases/tag/v51), verify every file from the repository root:

```bash
sha256sum -c SUBMISSION-SHA256SUMS.txt
```

## Release `v51` SHA-256 Checksums

| File | SHA-256 |
| --- | --- |
| `rolling-csf.pdf` | `512771ea5491c2134539603c8e01d694f94dd6298381c26452e5b57560bbfa8d` |
| `rolling-csf-supplement.tar.gz` | `0dea48385227d0abb9c581a19f30dc5b9143cbf25da4950a3dabbdbb14b47981` |
| `SUBMISSION-SHA256SUMS.txt` | `64a1e3cb20a25a0028343da2fc600d27dc7a3a083faf29c646ad153f7d82051b` |

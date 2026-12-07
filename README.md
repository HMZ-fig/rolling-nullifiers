# Fixed Equality Labels for Exact Rolling Rate Limits

Personal research project under `HMZ-fig` — release `v52` containing the paper PDF, standalone LaTeX source, and reproducible evaluation artifact.

## Contents

- [`rolling-csf.pdf`](rolling-csf.pdf) — Paper PDF (canonical deterministic `pdfLaTeX` build).
- [`tex-source/`](tex-source/) — Standalone 3-engine verified LaTeX source (`pdflatex`, `xelatex`, `lualatex`); see [`tex-source/BUILD.txt`](tex-source/BUILD.txt).
- [`rolling-csf-supplement.tar.gz`](rolling-csf-supplement.tar.gz) — Reproducible evaluation artifact (tracked via Git LFS and attached directly to [GitHub Release `v52`](https://github.com/HMZ-fig/rolling-nullifiers/releases/tag/v52)).
- [`SUBMISSION-SHA256SUMS.txt`](SUBMISSION-SHA256SUMS.txt) — SHA-256 checksum manifest covering the PDF, supplement tarball, and all `tex-source/` files.

## Verification

After cloning (with `git lfs pull` for the supplement tarball) or downloading the assets directly from [GitHub Release `v52`](https://github.com/HMZ-fig/rolling-nullifiers/releases/tag/v52), verify every file from the repository root:

```bash
sha256sum -c SUBMISSION-SHA256SUMS.txt
```

## Release `v52` SHA-256 Checksums

| File | SHA-256 |
| --- | --- |
| `rolling-csf.pdf` | `8f28b8d05607aa5ca5cbf44f8c552fec6638375d7290a77c4ffffd1a84ccab10` |
| `rolling-csf-supplement.tar.gz` | `0dea48385227d0abb9c581a19f30dc5b9143cbf25da4950a3dabbdbb14b47981` |
| `SUBMISSION-SHA256SUMS.txt` | `c35f752e3c7bc606d1a32fe1e89de2cf632e5ebf118754a31376f7d73e5eaacf` |

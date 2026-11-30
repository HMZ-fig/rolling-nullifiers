# Rolling Nullifiers

Rolling Nullifiers provides exact anonymous sliding-window quotas for state-bounded shielded pools and other anonymous services. Direct Dyadic caps each enrolled seed at $q$ accepts per scope in any $W$-tick window. It uses $1+\lceil\log_2 W\rceil$ equality tags per request, giving $\Theta(\log W)$ tag cost. Clients can prepare proofs independently for a fixed tick, lane, and registry root. The paper proves a lower bound in the history-independent public equality-tag model.

The evaluated prototype is a confidential reporting relay with a payload-only public feed and a durable outbox. Across eight loopback histories, the artifact records **22,136 HTTPS requests** and **19,000 Groth16 verifications**. At $W=65{,}536$, Direct Dyadic reached **4,420 peak live tags** and **35.57 ± 1.28 requests/s** (mean ± sample standard deviation across two runs). Conformance matched **285 of 285** decisions. Live rate state expires with the window as the authoritative tick advances. The evaluation uses synthetic traffic and development proving keys. [Paper, §5](v4-pets-accept/paper/popets_submission.pdf)

## Repository layout

| Path | Contents |
| --- | --- |
| [Paper PDF](v4-pets-accept/paper/popets_submission.pdf) | PoPETs manuscript, with [LaTeX source](v4-pets-accept/paper/popets_submission.tex) containing the figures and bibliography. |
| [`v4-pets-accept/`](v4-pets-accept/) | Frozen paper and system artifact with relay code, proof pools, benchmark and conformance evidence, and SHA-256 manifests. |
| [`v2-pets-upgrade/`](v2-pets-upgrade/) and [`v3-pets-final/`](v3-pets-final/) | Pinned Circom inputs, cover certificates, and historical evidence used by the v4 verifiers. |
| [Presentation](presentation/Rolling-Nullifiers-Presentation.pptx) | 14-slide Chinese keynote deck with [speaker notes](presentation/SPEAKER-NOTES.md), [figures](presentation/figures/), and [build script](presentation/build_deck.py). |

## Verify the release

Run from the repository root. The paper and system checks use the standard libraries in Python 3.10+ and Node.js 22, respectively. Clone with Git LFS enabled, or run `git lfs pull` to retrieve the pinned development Phase 1 transcript.

```sh
python -B v4-pets-accept/paper/verify_v4_paper.py
node repro/verify_integrity.mjs
python -B presentation/verify_deck.py
```

- **Paper.** Recomputes tables and checks packet vectors, integer cover certificates, and paper hashes against the frozen evidence.
- **System.** Runs the [original verifier](v4-pets-accept/system/verify_integrity.mjs) in a temporary layout inside the checkout. The original resolves pinned inputs relative to its historic workspace. The launcher recreates that layout and removes it after the check.
- **Presentation.** Re-renders figures and checks slide text, geometry, and embedded notes. Use Windows with Microsoft YaHei, Segoe UI, Segoe UI Symbol, and Consolas. The verified Python package versions are `python-pptx==1.0.2`, `matplotlib==3.10.9`, `Pillow==12.3.0`, and `numpy==2.2.6`. To rebuild the PowerPoint and figures, run `python -B presentation/build_deck.py` in the same environment.

For the relay conformance and benchmark replay procedures, see the [system evaluation report](v4-pets-accept/system/SYSTEM-EVAL-V4-REPORT.md).

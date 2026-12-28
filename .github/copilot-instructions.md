# Copilot Code Review Instructions — `paje`

Follow the shared policy in `Xbuka/lago/REVIEW.md` (`ref: main`). Humans remain accountable for merge approval; automated findings are advisory.

## Repository Role & Invariants
- **`paje`** is the neutral benchmark arena and paired autoresearch runner built with **Bun/TS + `mise`**.
- **Strict zero-Python invariant:** never introduce Python scripts, `pyproject.toml`, or Python dependencies here (ML/data lives in `tempo`).
- **Benchmark integrity:** keep paired A/A calibration, `min_gain`, and keep/discard decisions honest, reproducible, and free of synthetic scores.
- **Zero secrets, API keys, or local home paths** in committed code, configs, or benchmark artifacts.

## Passes (Tag Every Finding)
- **Bugs:** biased pairing, non-deterministic seeds, flawed `min_gain`/A-A math, silent benchmark failures, missing fail-closed exits.
- **Security:** secret/key leakage, unsandboxed command execution, local home paths, workflow permission widening.
- **Compliance:** diff matches `Contract` (Intent, Spec, ACs, AST anchors, `verify_layers`), `lago/REVIEW.md`, zero-Python boundary, and `lago/docs/glossary.yaml` terminology.

## Severity & Noise Cap
- Distinguish **Important** vs **Nit**; report at most **5 nits** per pull request and summarize extras as a count.
- Do **not** report formatting/lint issues already enforced by CI, generated files, lockfiles, or `.storage/`.

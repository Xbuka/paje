# Copilot Code Review Instructions — `paje`

Follow `Xbuka/lago/REVIEW.md` and `Xbuka/lago/docs/standards/APP_PRACTICES.md` (`LAG-STD-001`). Humans remain accountable for merge approval; automated findings are advisory.

## Repository Role & Invariants
- **Neutral benchmark arena & paired autoresearch runner** (`paired_bench`, A/A noise calibration, `min_gain`, 8 confirmation gates).
- **Strict stack boundary: Bun/TS + `mise` ONLY — ZERO Python** (`tempo` is the sole Python repo).
- **Neutral oracle:** never hardcode engine- or harness-specific shortcuts.
- **Schema contract:** validate reports against `lago/schemas/bench_ab.schema.json` (`bench_ab/1`).
- **Zero secrets, raw benchmark dumps, or local home paths** in git.
- **HITL surfaces strictly in PR Artifacts** (`Contract`, `Proof`, `Review`, `Decisions`, plus `Bench A-B` `embedded_html` for `bench`/`perf` labels).

## Passes (Tag Every Finding)
- **Bugs:** broken A/A noise math, missing gate enforcement, nondeterministic keep/discard decisions.
- **Security:** secret/path leaks, unsafe shell interpolation, Python creeping into `paje`.
- **Compliance:** diff matches `Contract`, `lago/REVIEW.md`, and `APP_PRACTICES.md`.

## Severity & Noise Cap
- Distinguish **Important** vs **Nit**; cap at **5 nits** per PR.
- Do not report formatting/lint issues enforced by CI or `gitleaks`.

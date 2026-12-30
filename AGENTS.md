# paje — Agent Entrypoint (< 1 page)

- **Brain:** `Xbuka/lago` (`ref: main`) — read `AGENTS.md`, `STATUS.md`, `REVIEW.md`, `docs/glossary.yaml` (matched terms only), and `docs/adr/ADR-004-alpha-snapshot-and-beta-backlog.md`.
- **Role:** Neutral benchmark arena and paired autoresearch runner (`paired_bench`, A/A noise calibration, `min_gain`, 8 confirmation gates).

## Commands
- After cloning, run `mise install` before the first commit: it installs the secret-scan Git hook.
- Secret scan: `gitleaks detect --no-git --source . --config .gitleaks.toml --no-banner --redact`
- When arena suites migrate in `v0.2`: `bun test`

## Conventions & Guardrails
- **Strict stack boundary: Bun/TS + `mise` ONLY — ZERO Python** (`tempo` is the sole Python repo).
- PR-only into `main` with Option A PR Artifacts (`Contract` + mandatory HEAD-pinned `Proof`, `Review`, `Decisions`, plus `Bench A-B` `embedded_html` for `bench`/`perf` labels).
- The `pr-artifacts` status turns green only when the four exist for HEAD and the review says approve; a `needs-owner` PR also waits for the owner's approval (LAG-ADR-016).
- Neutral oracle: never hardcode engine- or harness-specific shortcuts.
- **2-mistake rule:** add a line here only after an agent repeats the same mistake twice.

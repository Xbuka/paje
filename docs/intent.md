---
type: Intent
id: PAJ-INT-001
title: "Repo Intent — paje (Neutral Benchmark Arena & Autoresearch)"
description: "Scope, pure Bun/TS + mise stack law, scientific paired-benchmark discipline, non-goals, and invariants for paje."
repo: paje
pause: false
rag_index: true
tags: [boiuna, paje, intent, benchmark, autoresearch, bun, typescript, mise]
related:
  - docs/vision/VISION.md
  - https://github.com/Xbuka/quilombo/blob/main/docs/intent.md
created: 2026-12-28
updated: 2026-12-28
---

# Repo Intent — `paje`

> Local intent for **`paje`**, governed by the global Boiuna direction in
> `Xbuka/quilombo` (`docs/intent.md`).

## 1. Purpose

Serve as Boiuna's **neutral, independent arena** for empirical comparison and isolated
autoresearch across inference engines (`capoeira` vs. MTPLX/others), models (local vs.
frontier), agents, and harness configurations — applying the rigorous paired-benchmark
method proven in `llm-homelab`.

## 2. Core Outcomes

1. **Separate real gain from noise:** calibrate baseline variance with A/A runs and enforce
   `min_gain` thresholds on paired A/B comparisons before declaring any improvement.
2. **Safe, reproducible autoresearch:** run time-budgeted `program.md` experiments in
   isolated worktrees/sandboxes with deterministic confirmation gates and clear `keep/discard`.
3. **Feed Boiuna's evidence plane:** emit real `run_record/1` and OTLP metadata into
   `tempo/mefisto` so cost, latency, and quality live in one queryable contract.

## 3. Non-Goals

- **Zero Python:** `paje` uses exclusively **Bun/TypeScript + `mise`** (Python stays
  restricted to `tempo`). Legacy `llm-homelab/bench/*.py` scripts migrate to Bun/TS.
- Never self-promotes or auto-merges `autoresearch/*` PRs (human merges after confirmation).
- Never duplicates `tempo/saci` (which owns data verifiers, product evals, and qualitative
  Judge gold-set calibration).
- Never edits target engines' CPU oracles or frozen test suites.

## 4. Non-Negotiable Invariants

1. **Expectation fixed before the run:** every benchmark round writes its hypothesis,
   `min_gain`, sample size, and gates before measuring.
2. **Paired & calibrated:** no speed or quality claim without A/A noise calibration and
   confirmation gates run on the exact head SHA vs. `main`.
3. **Fail-closed restore:** if an autoresearch candidate fails verification or revert fails,
   stop immediately and report loudly — never swallow restore errors.
4. **Single GPU slot:** serialize local GPU benchmarks (one active job at a time).
5. **No benchmark dumps or weights in git:** raw artifacts go to `.storage/` or Plane 3;
   respect `pause: true` and English-only artifacts.

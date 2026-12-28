---
type: Vision
id: PAJ-VIS-001
title: "Repo Vision — paje (Paired Bench & Autoresearch Arena)"
description: "Neutral benchmark suites, statistical A/A + min_gain engine, isolated autoresearch workflow, and Bun/TS + mise architecture for paje."
repo: paje
rag_index: true
tags: [boiuna, paje, vision, benchmark, autoresearch, paired-bench, bun, mise]
related:
  - docs/intent.md
  - https://github.com/Xbuka/quilombo/blob/main/docs/vision/VISION.md
created: 2026-12-28
updated: 2026-12-28
---

# Repo Vision — `paje`

> *Pajé Morubixaba*, headmaster of **Colégio Boiuna**: the oracle and criterion of truth
> that sees past illusion and separates real improvement from benchmark noise.
> **Stack law: Bun/TypeScript + `mise` only (zero Python).**

## 1. Benchmark & Autoresearch Architecture

```mermaid
flowchart LR
    PROG["program.md (single metric, small editable surface, fixed budget)"]
    PROP["Proposer (local capoeira or frontier model)"]
    WT["Isolated Worktree + OS Sandbox (Seatbelt)"]
    GATES["Confirmation Gates (8 checks + CPU parity oracle for capoeira)"]
    AA["paired_bench (A/A noise calibration + min_gain)"]
    KEEP["KEEP -> autoresearch PR for human + run_record/1"]
    DISC["DISCARD -> revert + log lesson to tempo/mefisto"]

    PROG --> PROP --> WT --> GATES
    GATES -->|"FAIL"| DISC
    GATES -->|"PASS"| AA
    AA -->|"gain >= min_gain"| KEEP
    AA -->|"noise / regression"| DISC
```

## 2. Neutral Suites

| Suite | What It Measures | Primary Targets |
| --- | --- | --- |
| **`decode_bench`** | Warm/cold decode, prefill, TTFT, memory pressure, reasoning on/off | `capoeira` vs. MTPLX / reference engines |
| **`agent`** | Real coding-agent tasks with hidden verifiers, tool-call accuracy, cost | Local vs. frontier models, `escarlate/hugo`, external agents |
| **`greenfield`** | End-to-end build tasks with visual/functional references | Full stack / harness comparison |
| **`harness_ab`** | Paired A/B of skills, prompts, guardrails, routing (`palavras`/`Laya`) | Boiuna process improvements (`verified_changes / USD`) |

## 3. Core Statistical & Operational Rules

- **A/A calibration first:** measure baseline noise floor before trusting any delta.
- **Confirmation gates on head SHA:** engine candidates must pass parity + build/test gates;
  harness candidates must pass `chapeleira/caimana` deterministic recipes.
- **Human-owned merges:** `autoresearch/*` PRs always require owner review after paired
  confirmation on the exact head SHA (no auto-merge).
- **Evidence handoff:** every run emits `run_record/1` (canonical schema from `quilombo`)
  and OTLP metadata into `tempo/mefisto` — zero duplicate analytics layer inside `paje`.
- **Clean migration from `llm-homelab/bench/`:** reuse the proven Bun/TS autoresearch
  engine (`ar.ts`) and migrate remaining `*.py` bench scripts to Bun/TS + `mise`.

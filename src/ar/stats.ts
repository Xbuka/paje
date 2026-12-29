/**
 * Pure statistical helpers for A/A noise calibration, `min_gain`, 2-stage funnel
 * promotion, iteration budget estimation, and paired A/B keep/discard decisions.
 */
import { validateBenchABReport } from "../bench_ab/schema";
import {
  DEFAULT_FLOOR_MIN_GAIN,
  type AACalibrationResult,
  type BenchABReport,
  type BenchDecision,
  type FunnelPair,
  type MetricDirection,
  type PairedObservation,
} from "./types";

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const clamped = Math.max(0, Math.min(1, p));
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil(clamped * sorted.length) - 1));
  return sorted[idx];
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Relative gain of candidate vs baseline oriented so positive is always better. */
export function pairGain(
  baseline: number,
  candidate: number,
  direction: MetricDirection = "maximize",
): number {
  if (!Number.isFinite(baseline) || !Number.isFinite(candidate) || baseline <= 0) {
    throw new Error(`invalid paired values: baseline=${baseline}, candidate=${candidate}`);
  }
  const raw = (candidate - baseline) / baseline;
  return direction === "maximize" ? raw : -raw;
}

/** True when every contiguous window of length `reps` wins (> 0) with median >= minGain. */
function countFalsePositiveWindows(
  gains: readonly number[],
  reps: number,
  minGain: number,
): number {
  if (reps <= 0 || gains.length < reps) return 0;
  let fps = 0;
  for (let i = 0; i <= gains.length - reps; i += 1) {
    const window = gains.slice(i, i + reps);
    if (window.every((g) => g > 0) && median(window) >= minGain) {
      fps += 1;
    }
  }
  return fps;
}

/**
 * Calibrate A/A noise floor and smallest 0-false-positive `reps` using the same
 * formula as `llm-homelab` `LH-I003-S01`:
 *   aaNoiseBound = max(|pair_gain|)
 *   minGain      = max(floorMinGain, aaNoiseBound)
 *   reps         = smallest integer admitting 0 A/A windows with all>0 && median>=minGain
 */
export function calibrateAA(
  pairs: readonly Pick<FunnelPair, "tree" | "cand">[],
  options: { floorMinGain?: number; direction?: MetricDirection } = {},
): AACalibrationResult {
  if (pairs.length === 0) {
    throw new Error("calibrateAA requires at least one A/A pair");
  }
  const floorMinGain = options.floorMinGain ?? DEFAULT_FLOOR_MIN_GAIN;
  const direction = options.direction ?? "maximize";
  const gains = pairs.map((p) => pairGain(p.tree, p.cand, direction));
  const absGains = gains.map((g) => Math.abs(g));
  const rawNoiseBound = Math.max(...absGains);
  const rawMinGain = Math.max(floorMinGain, rawNoiseBound);
  const aaNoiseBound = round4(rawNoiseBound);
  const minGain = round4(rawMinGain);
  const falsePositivesAtReps1 = countFalsePositiveWindows(gains, 1, rawMinGain);

  let recommendedReps = gains.length + 1;
  for (let r = 1; r <= gains.length; r += 1) {
    if (countFalsePositiveWindows(gains, r, rawMinGain) === 0) {
      recommendedReps = r;
      break;
    }
  }
  return {
    pairs: pairs.length,
    minGainObserved: round4(Math.min(...gains)),
    medianGain: round4(median(gains)),
    p95AbsGain: round4(percentile(absGains, 0.95)),
    aaNoiseBound,
    minGain,
    falsePositivesAtReps1,
    recommendedReps,
  };
}

/** Promote candidate to Stage 2 only when every rep in the latest window wins and median >= minGain. */
export function shouldTriggerStage2(
  pairs: readonly FunnelPair[],
  reps: number,
  minGain: number,
): boolean {
  if (reps <= 0 || pairs.length < reps) return false;
  const window = pairs.slice(-reps);
  const gains: number[] = [];
  for (const p of window) {
    if (!Number.isFinite(p.tree) || !Number.isFinite(p.cand) || p.tree <= 0) {
      return false;
    }
    if (!(p.cand > p.tree)) return false;
    gains.push((p.cand - p.tree) / p.tree);
  }
  return median(gains) >= minGain;
}

/** Compute conservative iteration time budget (`1.25x` safety margin). */
export function computeIterationBudget(
  rebuildS: number,
  gatesS: number,
  secondsPerSample: number,
  reps: number,
): number {
  return Math.round(1.25 * (rebuildS + gatesS + 2 * reps * secondsPerSample));
}

export interface EvaluatePairedABInput {
  mode: "aa" | "ab";
  baselineId: string;
  candidateId: string;
  observations: readonly PairedObservation[];
  minGain: number;
  aaNoiseBound: number;
  gatesPassed: number;
  gatesTotal: number;
  judgeUnderClassification?: number;
  generatedAt?: string;
  notes?: string;
}

/** Produce a validated `bench_ab/1` keep/discard/inconclusive report fail-closed. */
export function evaluatePairedAB(input: EvaluatePairedABInput): BenchABReport {
  const underClass = input.judgeUnderClassification ?? 0;
  const validPairs = input.observations.filter((o) => o.driftOk);
  const measuredGain = validPairs.length > 0 ? round4(median(validPairs.map((o) => o.gain))) : 0;

  let decision: BenchDecision;
  if (input.mode === "aa") {
    const anyFalseKeep =
      validPairs.length > 0 && validPairs.every((o) => o.gain > 0) && measuredGain >= input.minGain;
    decision = validPairs.length === 0 ? "inconclusive" : anyFalseKeep ? "inconclusive" : "discard";
  } else if (underClass >= 1) {
    decision = "discard";
  } else if (input.gatesPassed < input.gatesTotal) {
    decision = "discard";
  } else if (validPairs.length === 0) {
    decision = "inconclusive";
  } else if (validPairs.every((o) => o.gain > 0) && measuredGain >= input.minGain) {
    decision = "keep";
  } else {
    decision = "discard";
  }

  return validateBenchABReport({
    schema_version: "bench_ab/1",
    generated_at: input.generatedAt ?? new Date().toISOString(),
    mode: input.mode,
    baseline_id: input.baselineId,
    candidate_id: input.candidateId,
    min_gain: input.minGain,
    aa_noise_bound: input.aaNoiseBound,
    measured_gain: measuredGain,
    gates_passed: input.gatesPassed,
    gates_total: input.gatesTotal,
    decision,
    judge_under_classification: underClass,
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
  });
}

/**
 * EC-1 verdict: routed versus unrouted on the same tasks, as `bench_ab/1`.
 *
 * Takes measured observations only. It runs no model, and an unmeasured cost is
 * an error, never zero.
 */
import type { BenchABReport } from "../ar/types";
import { validateBenchABReport } from "../bench_ab/schema";

export interface ArmRun {
  /** Cost of the run in one unit shared by both arms (USD or one quota kind). */
  cost: number;
  unit: string;
  passed: boolean;
}

export interface TaskPair {
  taskId: string;
  baseline: ArmRun;
  routed: ArmRun;
}

export interface SavingsOptions {
  baselineId: string;
  candidateId: string;
  generatedAt: string;
  minPairs?: number;
}

export interface SavingsVerdict {
  report: BenchABReport;
  routingCostSavingsPct: number;
  regressions: string[];
}

export function evaluateSavings(pairs: readonly TaskPair[], options: SavingsOptions): SavingsVerdict {
  const minPairs = options.minPairs ?? 8;
  if (pairs.length === 0) throw new Error("no paired observations");
  const ids = new Set(pairs.map((p) => p.taskId));
  if (ids.size !== pairs.length) throw new Error("task ids must be unique");
  const unit = pairs[0]!.baseline.unit;
  for (const run of pairs.flatMap((p) => [p.baseline, p.routed])) {
    if (!Number.isFinite(run.cost) || run.cost < 0) throw new Error("every run needs a measured cost");
    if (run.unit !== unit) throw new Error("costs of different units are never summed");
    if (typeof run.passed !== "boolean") throw new Error("every run needs a verdict");
  }
  const baseline = pairs.reduce((sum, p) => sum + p.baseline.cost, 0);
  if (baseline <= 0) throw new Error("baseline cost is zero, savings are undefined");
  const routed = pairs.reduce((sum, p) => sum + p.routed.cost, 0);
  const gain = (baseline - routed) / baseline;
  const regressions = pairs.filter((p) => p.baseline.passed && !p.routed.passed).map((p) => p.taskId);

  const enough = pairs.length >= minPairs;
  const decision = regressions.length > 0 || gain <= 0 ? "discard" : enough ? "keep" : "inconclusive";
  const report = validateBenchABReport({
    schema_version: "bench_ab/1",
    generated_at: options.generatedAt,
    mode: "ab",
    baseline_id: options.baselineId,
    candidate_id: options.candidateId,
    min_gain: 0,
    aa_noise_bound: 0,
    measured_gain: gain,
    gates_passed: [gain > 0, regressions.length === 0, enough].filter(Boolean).length,
    gates_total: 3,
    decision,
    notes: `${pairs.length} paired tasks, cost unit ${unit}, ${regressions.length} quality regression(s)`,
  });
  return { report, routingCostSavingsPct: gain * 100, regressions };
}

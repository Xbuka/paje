/**
 * Stratified holdout paired autoresearch runner for `saci` `noul` `params.criteria`
 * and `pass_threshold` with hard invariant `judge_under_classification == 0`.
 */
import { evaluatePairedAB, round4 } from "../ar/stats";
import type { BenchABReport, PairedObservation } from "../ar/types";
import type { GoldCase, NoulJudgePort, SaciCriteria, SaciRubric } from "./noul_port";

export interface DimensionEvalMetrics {
  cases: number;
  accuracy: number;
  underClassifications: number;
  overClassifications: number;
  kappa: number;
  threshold: number;
  status: "PASS" | "FAIL";
}

export interface RubricEvalSummary {
  passThreshold: number;
  macroAccuracy: number;
  judgeUnderClassification: number;
  judgeOverClassification: number;
  costUsd: number;
  dimensions: Record<string, DimensionEvalMetrics>;
}

export interface RubricCandidateMutation {
  id: string;
  passThreshold: number;
  criteriaOverrides?: Record<string, SaciCriteria>;
  notes?: string;
}

export interface CandidateEvalResult {
  mutation: RubricCandidateMutation;
  summary: RubricEvalSummary;
  gain: number;
  eligible: boolean;
  discardReason?: string;
}

export interface SaciAutoresearchResult {
  baseline: RubricEvalSummary;
  selected: CandidateEvalResult | null;
  candidates: CandidateEvalResult[];
  holdoutCount: number;
  trainCount: number;
  report: BenchABReport;
  observations: PairedObservation[];
}

function cohenKappa(pairs: readonly ["pass" | "fail", "pass" | "fail"][]): number {
  const n = pairs.length;
  if (n === 0) return 0;
  const observed = pairs.filter(([e, g]) => e === g).length / n;
  const expPass = pairs.filter(([e]) => e === "pass").length / n;
  const gotPass = pairs.filter(([, g]) => g === "pass").length / n;
  const expectedAgree = expPass * gotPass + (1 - expPass) * (1 - gotPass);
  if (expectedAgree >= 1) return observed === 1 ? 1 : 0;
  return round4((observed - expectedAgree) / (1 - expectedAgree));
}

/** Deterministic stratified split ensuring balanced pass/fail holdout with zero leakage. */
export function splitGoldHoldout(
  cases: readonly GoldCase[],
  holdoutRatio = 0.5,
): { train: GoldCase[]; holdout: GoldCase[] } {
  if (cases.length < 2) {
    throw new Error("splitGoldHoldout requires at least 2 gold cases");
  }
  const cleanPass = cases
    .filter((c) => Object.values(c.expected).every((v) => v === "pass"))
    .sort((a, b) => a.case_id.localeCompare(b.case_id));
  const withFail = cases
    .filter((c) => Object.values(c.expected).some((v) => v === "fail"))
    .sort((a, b) => a.case_id.localeCompare(b.case_id));

  const splitBucket = (bucket: GoldCase[]) => {
    const train: GoldCase[] = [];
    const holdout: GoldCase[] = [];
    const ratio = Math.max(0.1, Math.min(0.9, holdoutRatio));
    for (let i = 0; i < bucket.length; i += 1) {
      const targetHoldout = Math.round(bucket.length * ratio);
      const takeHoldout = holdout.length < targetHoldout && i % 2 === 1;
      if (takeHoldout || bucket.length - i <= targetHoldout - holdout.length) {
        holdout.push(bucket[i]);
      } else {
        train.push(bucket[i]);
      }
    }
    return { train, holdout };
  };

  const pSplit = splitBucket(cleanPass);
  const fSplit = splitBucket(withFail);
  return {
    train: [...pSplit.train, ...fSplit.train],
    holdout: [...pSplit.holdout, ...fSplit.holdout],
  };
}

/** Pure immutable mutation returning a new rubric with updated `params.criteria`. */
export function applyRubricCandidate(
  baseRubric: SaciRubric,
  mutation: RubricCandidateMutation,
): SaciRubric {
  const overrides = mutation.criteriaOverrides ?? {};
  return {
    ...baseRubric,
    dimensions: baseRubric.dimensions.map((dim) => {
      const override = overrides[dim.id];
      if (!override) return dim;
      return {
        ...dim,
        params: {
          ...(dim.params ?? {}),
          criteria: {
            true: override.true.trim(),
            false: override.false.trim(),
          },
        },
      };
    }),
  };
}

/** Evaluate a rubric and `passThreshold` over a gold split using `NoulJudgePort`. */
export async function evaluateRubricOnGold(
  rubric: SaciRubric,
  cases: readonly GoldCase[],
  judge: NoulJudgePort,
  passThreshold: number,
): Promise<RubricEvalSummary> {
  if (cases.length === 0) throw new Error("evaluateRubricOnGold requires non-empty gold split");
  const buckets = new Map<string, ["pass" | "fail", "pass" | "fail"][]>();
  for (const dim of rubric.dimensions) buckets.set(dim.id, []);

  let costUsd = 0;
  for (const item of cases) {
    const res = await judge.judge(item.text, rubric, passThreshold);
    costUsd += res.costUsd;
    for (const dim of rubric.dimensions) {
      const expected = item.expected[dim.id];
      const got = res.labels[dim.id];
      if (!expected || !got) {
        throw new Error(`missing expected or predicted label for ${item.case_id}:${dim.id}`);
      }
      buckets.get(dim.id)?.push([expected, got]);
    }
  }

  const dimensions: Record<string, DimensionEvalMetrics> = {};
  let totalUnder = 0;
  let totalOver = 0;
  const accuracies: number[] = [];

  for (const dim of rubric.dimensions) {
    const pairs = buckets.get(dim.id) ?? [];
    const exact = pairs.filter(([e, g]) => e === g).length;
    const accuracy = round4(exact / pairs.length);
    const under = pairs.filter(([e, g]) => e === "fail" && g === "pass").length;
    const over = pairs.filter(([e, g]) => e === "pass" && g === "fail").length;
    totalUnder += under;
    totalOver += over;
    accuracies.push(accuracy);
    dimensions[dim.id] = {
      cases: pairs.length,
      accuracy,
      underClassifications: under,
      overClassifications: over,
      kappa: cohenKappa(pairs),
      threshold: dim.threshold,
      status: accuracy >= dim.threshold ? "PASS" : "FAIL",
    };
  }

  const macroAccuracy = round4(accuracies.reduce((a, b) => a + b, 0) / accuracies.length);
  return {
    passThreshold,
    macroAccuracy,
    judgeUnderClassification: totalUnder,
    judgeOverClassification: totalOver,
    costUsd: round4(costUsd),
    dimensions,
  };
}

/**
 * Run paired autoresearch on the **holdout gold set** across candidate rubric/threshold
 * mutations. Strictly enforces `judge_under_classification == 0`: any candidate with
 * an under-classification is forced to `discard` regardless of macro accuracy gain.
 */
export async function runSaciPairedAutoresearch(options: {
  baseRubric: SaciRubric;
  baselineThreshold: number;
  goldCases: readonly GoldCase[];
  candidates: readonly RubricCandidateMutation[];
  judge: NoulJudgePort;
  minGain?: number;
  aaNoiseBound?: number;
  holdoutRatio?: number;
  generatedAt?: string;
}): Promise<SaciAutoresearchResult> {
  const minGain = options.minGain ?? 0.02;
  const aaNoiseBound = options.aaNoiseBound ?? 0;
  const split = splitGoldHoldout(options.goldCases, options.holdoutRatio ?? 0.5);
  const baseline = await evaluateRubricOnGold(
    options.baseRubric,
    split.holdout,
    options.judge,
    options.baselineThreshold,
  );
  const baseDenom = Math.max(0.0001, baseline.macroAccuracy);
  const candidates: CandidateEvalResult[] = [];

  for (const mutation of options.candidates) {
    const mutatedRubric = applyRubricCandidate(options.baseRubric, mutation);
    const summary = await evaluateRubricOnGold(
      mutatedRubric,
      split.holdout,
      options.judge,
      mutation.passThreshold,
    );
    const gain = round4((summary.macroAccuracy - baseline.macroAccuracy) / baseDenom);
    let eligible = true;
    let discardReason: string | undefined;
    if (summary.judgeUnderClassification > 0) {
      eligible = false;
      discardReason = `judge_under_classification=${summary.judgeUnderClassification}`;
    } else if (gain < minGain) {
      eligible = false;
      discardReason = `gain=${gain}<min_gain=${minGain}`;
    }
    candidates.push({ mutation, summary, gain, eligible, discardReason });
  }

  const eligible = candidates
    .filter((c) => c.eligible)
    .sort((a, b) => b.summary.macroAccuracy - a.summary.macroAccuracy || a.summary.judgeOverClassification - b.summary.judgeOverClassification);
  const bestOverall = [...candidates].sort((a, b) => b.gain - a.gain)[0] ?? null;
  const selected = eligible[0] ?? null;
  const focus = selected ?? bestOverall;

  const observations: PairedObservation[] = candidates.map((c, idx) => ({
    pairIndex: idx,
    order: idx % 2 === 0 ? "AB" : "BA",
    baseline: baseline.macroAccuracy,
    candidate: c.summary.macroAccuracy,
    gain: c.gain,
    baselineMhz: null,
    candidateMhz: null,
    driftOk: c.summary.judgeUnderClassification === 0,
    drift: null,
  }));

  const report = evaluatePairedAB({
    mode: "ab",
    baselineId: `${options.baseRubric.id}@t${options.baselineThreshold}`,
    candidateId: focus ? `${options.baseRubric.id}:${focus.mutation.id}@t${focus.mutation.passThreshold}` : `${options.baseRubric.id}:none`,
    observations: selected
      ? [
          {
            pairIndex: 0,
            order: "AB",
            baseline: baseline.macroAccuracy,
            candidate: selected.summary.macroAccuracy,
            gain: selected.gain,
            baselineMhz: null,
            candidateMhz: null,
            driftOk: true,
            drift: null,
          },
        ]
      : observations.slice(0, 1),
    minGain,
    aaNoiseBound,
    gatesPassed: selected ? 1 : 0,
    gatesTotal: 1,
    judgeUnderClassification: focus ? focus.summary.judgeUnderClassification : 0,
    generatedAt: options.generatedAt,
    notes: selected
      ? `Kept ${selected.mutation.id} on ${split.holdout.length} holdout cases (macro_acc ${baseline.macroAccuracy} -> ${selected.summary.macroAccuracy}, under_class=0, provider=${options.judge.provider}:${options.judge.model}).`
      : `All ${candidates.length} candidate(s) discarded on ${split.holdout.length} holdout cases (hard invariant judge_under_classification == 0, min_gain=${minGain}).`,
  });

  return {
    baseline,
    selected,
    candidates,
    holdoutCount: split.holdout.length,
    trainCount: split.train.length,
    report,
    observations,
  };
}

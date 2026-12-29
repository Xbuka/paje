/**
 * Fail-closed validator for `bench_ab/1` reports matching
 * `lago/schemas/bench_ab.schema.json` (zero external dependencies).
 */
import type { BenchABReport } from "../ar/types";

const ALLOWED_KEYS = new Set([
  "schema_version",
  "generated_at",
  "mode",
  "baseline_id",
  "candidate_id",
  "min_gain",
  "aa_noise_bound",
  "measured_gain",
  "gates_passed",
  "gates_total",
  "decision",
  "judge_under_classification",
  "notes",
]);

const MODES = new Set(["aa", "ab"]);
const DECISIONS = new Set(["keep", "discard", "inconclusive"]);

function isNonEmptyString(val: unknown): val is string {
  return typeof val === "string" && val.length >= 1;
}

function isFiniteNumber(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val);
}

function isNonNegInt(val: unknown): val is number {
  return isFiniteNumber(val) && Number.isInteger(val) && val >= 0;
}

/** Validate an unknown value strictly against `bench_ab/1` and throw on any violation. */
export function validateBenchABReport(raw: unknown): BenchABReport {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("bench_ab/1 report must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;

  for (const key of Object.keys(obj)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`bench_ab/1 unexpected property: ${key}`);
    }
  }

  if (obj.schema_version !== "bench_ab/1") {
    throw new Error(`bench_ab/1 schema_version must be "bench_ab/1"`);
  }
  if (!isNonEmptyString(obj.generated_at)) {
    throw new Error("bench_ab/1 generated_at must be a non-empty string");
  }
  if (!isNonEmptyString(obj.mode) || !MODES.has(obj.mode)) {
    throw new Error('bench_ab/1 mode must be "aa" or "ab"');
  }
  if (!isNonEmptyString(obj.baseline_id)) {
    throw new Error("bench_ab/1 baseline_id must be a non-empty string");
  }
  if (!isNonEmptyString(obj.candidate_id)) {
    throw new Error("bench_ab/1 candidate_id must be a non-empty string");
  }
  if (!isFiniteNumber(obj.min_gain) || obj.min_gain < 0) {
    throw new Error("bench_ab/1 min_gain must be a number >= 0");
  }
  if (!isFiniteNumber(obj.aa_noise_bound) || obj.aa_noise_bound < 0) {
    throw new Error("bench_ab/1 aa_noise_bound must be a number >= 0");
  }
  if (obj.measured_gain !== undefined && !isFiniteNumber(obj.measured_gain)) {
    throw new Error("bench_ab/1 measured_gain must be a finite number");
  }
  if (!isNonNegInt(obj.gates_passed)) {
    throw new Error("bench_ab/1 gates_passed must be an integer >= 0");
  }
  if (obj.gates_total !== undefined) {
    if (!isNonNegInt(obj.gates_total) || obj.gates_total < 1) {
      throw new Error("bench_ab/1 gates_total must be an integer >= 1");
    }
  }
  if (!isNonEmptyString(obj.decision) || !DECISIONS.has(obj.decision)) {
    throw new Error('bench_ab/1 decision must be "keep", "discard", or "inconclusive"');
  }
  if (obj.judge_under_classification !== undefined) {
    if (!isNonNegInt(obj.judge_under_classification)) {
      throw new Error("bench_ab/1 judge_under_classification must be an integer >= 0");
    }
    if (obj.judge_under_classification >= 1 && obj.decision === "keep") {
      throw new Error(
        'bench_ab/1 invariant violation: decision cannot be "keep" when judge_under_classification >= 1',
      );
    }
  }
  if (obj.notes !== undefined && typeof obj.notes !== "string") {
    throw new Error("bench_ab/1 notes must be a string");
  }

  return obj as unknown as BenchABReport;
}

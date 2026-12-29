/**
 * Shared pure domain types and ports for `paje`'s neutral paired benchmark arena
 * and autoresearch runner (pure Bun/TS, zero Python).
 */

export const PACK_GATES = [
  "idxb_sparse",
  "idxc_plan",
  "v9_e2e",
  "v11b_fused",
  "v13b_mtp",
  "v14_verify",
  "v15_spec",
  "idxg_long_mtp",
] as const;

export const PACK_GATE_SET: ReadonlySet<string> = new Set(PACK_GATES);

export type PackGate = (typeof PACK_GATES)[number];
export type MetricDirection = "maximize" | "minimize";
export type BenchMode = "aa" | "ab";
export type BenchDecision = "keep" | "discard" | "inconclusive";

export const DEFAULT_GPU_LOCK = "/tmp/capoeira-gpu.lock";
export const DEFAULT_MAX_CLOCK_DRIFT = 0.03;
export const DEFAULT_FLOOR_MIN_GAIN = 0.02;
export const DEFAULT_CAPOEIRA_URL = "http://127.0.0.1:8011";

export interface BenchSampleResult {
  ok: boolean;
  retry?: boolean;
  reason?: string;
  payload?: {
    decode_tok_s?: number;
    ttft_s?: number;
    verify3_tok_s_gpu?: number;
    verify3_gpu_ms?: number;
    gpu_mhz: number | null;
    ctx?: string;
    arm: string;
    stage2?: string;
  };
}

export interface FunnelPair {
  tree: number;
  cand: number;
  tree_mhz?: number | null;
  cand_mhz?: number | null;
}

export interface FunnelState {
  candKey: string;
  pendingArm: { arm: string; metric: number; gpu_mhz: number | null } | null;
  pairs: FunnelPair[];
}

export interface PairedObservation {
  pairIndex: number;
  order: "AB" | "BA";
  baseline: number;
  candidate: number;
  gain: number;
  baselineMhz: number | null;
  candidateMhz: number | null;
  driftOk: boolean;
  drift: number | null;
}

export interface AACalibrationResult {
  pairs: number;
  minGainObserved: number;
  medianGain: number;
  p95AbsGain: number;
  aaNoiseBound: number;
  minGain: number;
  falsePositivesAtReps1: number;
  recommendedReps: number;
}

export interface GateOutcome {
  gate: string;
  ok: boolean;
  code: number;
  detail: string;
}

export interface GateSuiteResult {
  passed: number;
  total: number;
  results: GateOutcome[];
}

export interface GateRunnerPort {
  runGate(gate: string, cwd: string): Promise<GateOutcome>;
}

export interface ArmSample {
  metric: number;
  gpuMhz: number | null;
  ttftS?: number;
  ok: boolean;
  reason?: string;
}

export interface BenchArmPort {
  readonly id: string;
  sample(pairIndex: number): Promise<ArmSample>;
}

export interface BenchABReport {
  schema_version: "bench_ab/1";
  generated_at: string;
  mode: BenchMode;
  baseline_id: string;
  candidate_id: string;
  min_gain: number;
  aa_noise_bound: number;
  measured_gain?: number;
  gates_passed: number;
  gates_total?: number;
  decision: BenchDecision;
  judge_under_classification?: number;
  notes?: string;
}

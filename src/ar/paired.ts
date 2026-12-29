/**
 * Neutral ABBA paired benchmark runner and `CapoeiraDecodeArm` HTTP adapter
 * (zero Python, `$0.00` marginal cost against `capoeira` on loopback port 8011).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runAllConfirmationGates } from "./gates";
import { calibrateAA, evaluatePairedAB, pairGain, round4 } from "./stats";
import {
  DEFAULT_CAPOEIRA_URL,
  DEFAULT_FLOOR_MIN_GAIN,
  DEFAULT_MAX_CLOCK_DRIFT,
  PACK_GATES,
  type AACalibrationResult,
  type BenchABReport,
  type BenchArmPort,
  type BenchMode,
  type FunnelState,
  type GateRunnerPort,
  type GateSuiteResult,
  type MetricDirection,
  type PairedObservation,
} from "./types";
import { checkClockDrift } from "./validators";

export function readFunnelState(statePath: string, candKey: string): FunnelState {
  try {
    if (existsSync(statePath)) {
      const parsed = JSON.parse(readFileSync(statePath, "utf8")) as FunnelState;
      if (parsed && parsed.candKey === candKey && Array.isArray(parsed.pairs)) {
        return parsed;
      }
    }
  } catch {
    // start fresh on corrupt state
  }
  return { candKey, pendingArm: null, pairs: [] };
}

export function writeFunnelState(statePath: string, state: FunnelState): void {
  mkdirSync(path.dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state)}\n`, "utf8");
}

export interface PairedBenchOptions {
  mode: BenchMode;
  baseline: BenchArmPort;
  candidate: BenchArmPort;
  reps: number;
  direction?: MetricDirection;
  minGain?: number;
  aaNoiseBound?: number;
  floorMinGain?: number;
  maxClockDrift?: number;
  gates?: readonly string[];
  gateRunner?: GateRunnerPort;
  cwd?: string;
  judgeUnderClassification?: number;
  notes?: string;
}

export interface PairedBenchOutput {
  report: BenchABReport;
  calibration?: AACalibrationResult;
  pairs: PairedObservation[];
  gateSuite?: GateSuiteResult;
}

/**
 * Execute ABBA paired sampling across any two `BenchArmPort` implementations.
 * Enforces intra-pair GPU clock drift checks, optional confirmation gates, and
 * fail-closed `bench_ab/1` report validation.
 */
export async function runPairedBench(options: PairedBenchOptions): Promise<PairedBenchOutput> {
  if (!Number.isInteger(options.reps) || options.reps < 1) {
    throw new Error(`runPairedBench requires reps >= 1, got ${options.reps}`);
  }
  const direction = options.direction ?? "maximize";
  const maxClockDrift = options.maxClockDrift ?? DEFAULT_MAX_CLOCK_DRIFT;
  const pairs: PairedObservation[] = [];

  for (let i = 0; i < options.reps; i += 1) {
    const order: "AB" | "BA" = i % 2 === 0 ? "AB" : "BA";
    const first = order === "AB" ? options.baseline : options.candidate;
    const second = order === "AB" ? options.candidate : options.baseline;
    const s1 = await first.sample(i);
    const s2 = await second.sample(i);
    const baseSample = order === "AB" ? s1 : s2;
    const candSample = order === "AB" ? s2 : s1;
    if (!baseSample.ok || !candSample.ok) {
      throw new Error(
        `paired sample failed at pair ${i + 1}: baseline=${baseSample.reason ?? "ok"} candidate=${candSample.reason ?? "ok"}`,
      );
    }
    const driftCheck = checkClockDrift(baseSample.gpuMhz, candSample.gpuMhz, maxClockDrift);
    pairs.push({
      pairIndex: i,
      order,
      baseline: round4(baseSample.metric),
      candidate: round4(candSample.metric),
      gain: round4(pairGain(baseSample.metric, candSample.metric, direction)),
      baselineMhz: baseSample.gpuMhz,
      candidateMhz: candSample.gpuMhz,
      driftOk: driftCheck.ok,
      drift: driftCheck.drift !== null ? round4(driftCheck.drift) : null,
    });
  }

  let calibration: AACalibrationResult | undefined;
  let aaNoiseBound = options.aaNoiseBound ?? 0;
  let minGain = options.minGain ?? DEFAULT_FLOOR_MIN_GAIN;

  if (options.mode === "aa") {
    const driftFree = pairs.filter((p) => p.driftOk);
    const source = driftFree.length > 0 ? driftFree : pairs;
    calibration = calibrateAA(
      source.map((p) => ({ tree: p.baseline, cand: p.candidate })),
      { floorMinGain: options.floorMinGain ?? DEFAULT_FLOOR_MIN_GAIN, direction },
    );
    aaNoiseBound = calibration.aaNoiseBound;
    minGain = calibration.minGain;
  }

  const gates = options.gates ?? PACK_GATES;
  let gateSuite: GateSuiteResult | undefined;
  let gatesPassed = 0;
  let gatesTotal = gates.length;

  if (options.gateRunner) {
    gateSuite = await runAllConfirmationGates(gates, options.gateRunner, options.cwd ?? process.cwd());
    gatesPassed = gateSuite.passed;
    gatesTotal = gateSuite.total;
  } else if (options.mode === "aa") {
    gatesPassed = gates.length;
  }

  const report = evaluatePairedAB({
    mode: options.mode,
    baselineId: options.baseline.id,
    candidateId: options.candidate.id,
    observations: pairs,
    minGain,
    aaNoiseBound,
    gatesPassed,
    gatesTotal,
    judgeUnderClassification: options.judgeUnderClassification,
    notes: options.notes,
  });

  return { report, calibration, pairs, gateSuite };
}

/** Pure HTTP OpenAI-compatible decode arm targeting `capoeira` at `$0.00` marginal cost. */
export class CapoeiraDecodeArm implements BenchArmPort {
  constructor(
    readonly id: string,
    private readonly baseUrl: string = DEFAULT_CAPOEIRA_URL,
    private readonly model: string = "qwen4-mtplx",
    private readonly prompt: string = "Summarize the invariant in one sentence.",
    private readonly maxTokens: number = 64,
    private readonly timeoutMs: number = 30_000,
  ) {}

  async sample(_pairIndex: number): Promise<{
    metric: number;
    gpuMhz: number | null;
    ttftS?: number;
    ok: boolean;
    reason?: string;
  }> {
    const endpoint = `${this.baseUrl.replace(/\/+$/, "")}/v1/chat/completions`;
    const started = performance.now();
    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          messages: [{ role: "user", content: this.prompt }],
          max_tokens: this.maxTokens,
          temperature: 0,
          stream: false,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!resp.ok) {
        return { metric: 0, gpuMhz: null, ok: false, reason: `http_${resp.status}` };
      }
      const data = (await resp.json()) as {
        usage?: { completion_tokens?: number };
      };
      const elapsedS = Math.max(0.001, (performance.now() - started) / 1000);
      const completionTokens = data.usage?.completion_tokens;
      if (typeof completionTokens !== "number" || !Number.isFinite(completionTokens) || completionTokens <= 0) {
        return { metric: 0, gpuMhz: null, ok: false, reason: "missing_completion_tokens" };
      }
      return {
        metric: completionTokens / elapsedS,
        gpuMhz: null,
        ttftS: elapsedS,
        ok: true,
      };
    } catch (err) {
      return { metric: 0, gpuMhz: null, ok: false, reason: `fetch_${(err as Error).name}` };
    }
  }
}

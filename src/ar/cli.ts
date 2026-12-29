#!/usr/bin/env bun
/**
 * Unified Bun/TS CLI for `paje`'s neutral paired benchmark arena (`PAJ-S-001`).
 *
 * Subcommands:
 *   calibrate-aa --input <pairs.json> [--out <report.json>] [--html-out <file.html>]
 *   paired-ab --input <run.json> [--out <report.json>] [--html-out <file.html>]
 *   gate <gate_name>
 *   render-html --input <report.json> --html-out <file.html>
 *   validate-report --input <report.json>
 *   proxy <listen_port> <upstream_port> <thinking_budget> [temperature]
 *   --self-test-ec1 [--out <report.json>] [--html-out <file.html>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderBenchABHtml } from "../bench_ab/render_html";
import { validateBenchABReport } from "../bench_ab/schema";
import { CargoGateRunner } from "./gates";
import { runPairedBench } from "./paired";
import { startProposerProxy } from "./proxy";
import { calibrateAA } from "./stats";
import {
  PACK_GATES,
  type BenchABReport,
  type BenchArmPort,
  type FunnelPair,
  type GateRunnerPort,
  type PairedObservation,
} from "./types";
import {
  resolveSmokeGate,
  validateGateName,
  validateNonNegInt,
  validatePort,
  validateTemperature,
} from "./validators";

function flag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

function writeFileEnsureDir(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function fixedArm(id: string, samples: readonly { metric: number; gpuMhz: number | null }[]): BenchArmPort {
  return {
    id,
    async sample(pairIndex: number) {
      const s = samples[pairIndex];
      if (!s) return { metric: 0, gpuMhz: null, ok: false, reason: "missing_sample" };
      return { metric: s.metric, gpuMhz: s.gpuMhz, ok: true };
    },
  };
}

/** Empirical `llm-homelab` Run 1 A/A calibration pairs (`decode_tok_s`, `gpu_mhz`). */
const EC1_AA_RUN1: readonly { base: number; cand: number; baseMhz: number; candMhz: number }[] = [
  { base: 75.75, cand: 79.14, baseMhz: 1175, candMhz: 1131 },
  { base: 74.96, cand: 75.65, baseMhz: 1055, candMhz: 1111 },
  { base: 74.68, cand: 75.74, baseMhz: 1084, candMhz: 996 },
  { base: 71.17, cand: 71.91, baseMhz: 994, candMhz: 1014 },
  { base: 69.29, cand: 68.90, baseMhz: 1015, candMhz: 900 },
  { base: 64.15, cand: 67.38, baseMhz: 1012, candMhz: 946 },
  { base: 66.07, cand: 63.77, baseMhz: 907, candMhz: 994 },
  { base: 62.82, cand: 60.63, baseMhz: 906, candMhz: 957 },
  { base: 62.28, cand: 60.59, baseMhz: 944, candMhz: 894 },
];

export async function runEc1SelfTest(): Promise<{
  calibration: ReturnType<typeof calibrateAA>;
  keepReport: BenchABReport;
  discardReport: BenchABReport;
  pairs: PairedObservation[];
}> {
  const calibration = calibrateAA(
    EC1_AA_RUN1.map((p) => ({ tree: p.base, cand: p.cand })),
    { floorMinGain: 0.02, direction: "maximize" },
  );
  const passingGates: GateRunnerPort = {
    async runGate(gate) {
      return { gate, ok: true, code: 0, detail: "parity_ok" };
    },
  };
  const keepRun = await runPairedBench({
    mode: "ab",
    baseline: fixedArm("capoeira-main", [
      { metric: 85.0, gpuMhz: 1190 },
      { metric: 84.8, gpuMhz: 1195 },
      { metric: 85.2, gpuMhz: 1200 },
    ]),
    candidate: fixedArm("capoeira-cand-keep", [
      { metric: 90.8, gpuMhz: 1195 },
      { metric: 90.2, gpuMhz: 1190 },
      { metric: 91.0, gpuMhz: 1205 },
    ]),
    reps: 3,
    minGain: calibration.minGain,
    aaNoiseBound: calibration.aaNoiseBound,
    gates: PACK_GATES,
    gateRunner: passingGates,
    notes: `Calibrated from 9 empirical A/A pairs (min_gain=${calibration.minGain}, aa_noise_bound=${calibration.aaNoiseBound}, recommended_reps=${calibration.recommendedReps}).`,
  });
  const discardRun = await runPairedBench({
    mode: "ab",
    baseline: fixedArm("capoeira-main", [
      { metric: 85.0, gpuMhz: 1190 },
      { metric: 84.8, gpuMhz: 1195 },
      { metric: 85.2, gpuMhz: 1200 },
    ]),
    candidate: fixedArm("capoeira-cand-noise", [
      { metric: 86.2, gpuMhz: 1192 },
      { metric: 85.5, gpuMhz: 1194 },
      { metric: 84.9, gpuMhz: 1198 },
    ]),
    reps: 3,
    minGain: calibration.minGain,
    aaNoiseBound: calibration.aaNoiseBound,
    gates: PACK_GATES,
    gateRunner: passingGates,
    notes: "Noise-band candidate rejected cleanly by min_gain and positive-window rules.",
  });
  return {
    calibration,
    keepReport: keepRun.report,
    discardReport: discardRun.report,
    pairs: keepRun.pairs,
  };
}

export async function main(argv: string[]): Promise<number> {
  const cmd = argv[0];
  try {
    if (cmd === "--self-test-ec1") {
      const result = await runEc1SelfTest();
      const outPath = flag(argv, "--out");
      const htmlPath = flag(argv, "--html-out");
      if (outPath) {
        writeFileEnsureDir(outPath, `${JSON.stringify(result.keepReport, null, 2)}\n`);
      }
      if (htmlPath) {
        const html = renderBenchABHtml(result.keepReport, result.pairs, {
          title: "PAJ-S-001 EC-1 — A/A Calibration & Keep/Discard",
          metricName: "decode_tok_s",
          unit: "tok/s",
        });
        writeFileEnsureDir(htmlPath, html);
      }
      console.log(JSON.stringify(result, null, 2));
      return result.keepReport.decision === "keep" && result.discardReport.decision === "discard"
        ? 0
        : 1;
    }

    if (cmd === "validate-report") {
      const input = flag(argv, "--input");
      if (!input) throw new Error("validate-report requires --input <report.json>");
      const validated = validateBenchABReport(JSON.parse(readFileSync(input, "utf8")));
      console.log(`OK bench_ab/1: ${validated.mode} ${validated.decision} (${validated.baseline_id} vs ${validated.candidate_id})`);
      return 0;
    }

    if (cmd === "render-html") {
      const input = flag(argv, "--input");
      const htmlOut = flag(argv, "--html-out");
      if (!input || !htmlOut) throw new Error("render-html requires --input and --html-out");
      const doc = JSON.parse(readFileSync(input, "utf8")) as BenchABReport;
      const report = validateBenchABReport(doc);
      writeFileEnsureDir(htmlOut, renderBenchABHtml(report));
      console.log(`wrote ${htmlOut}`);
      return 0;
    }

    if (cmd === "calibrate-aa") {
      const input = flag(argv, "--input");
      if (!input) throw new Error("calibrate-aa requires --input <pairs.json>");
      const raw = JSON.parse(readFileSync(input, "utf8")) as { pairs: FunnelPair[]; baseline_id?: string };
      const cal = calibrateAA(raw.pairs);
      const report = validateBenchABReport({
        schema_version: "bench_ab/1",
        generated_at: new Date().toISOString(),
        mode: "aa",
        baseline_id: raw.baseline_id ?? "baseline",
        candidate_id: raw.baseline_id ?? "baseline",
        min_gain: cal.minGain,
        aa_noise_bound: cal.aaNoiseBound,
        measured_gain: cal.medianGain,
        gates_passed: PACK_GATES.length,
        gates_total: PACK_GATES.length,
        decision: cal.recommendedReps <= raw.pairs.length ? "discard" : "inconclusive",
        notes: `A/A calibration across ${cal.pairs} pairs; recommended_reps=${cal.recommendedReps}`,
      });
      const outPath = flag(argv, "--out");
      if (outPath) writeFileEnsureDir(outPath, `${JSON.stringify(report, null, 2)}\n`);
      const htmlPath = flag(argv, "--html-out");
      if (htmlPath) writeFileEnsureDir(htmlPath, renderBenchABHtml(report));
      console.log(JSON.stringify({ calibration: cal, report }, null, 2));
      return 0;
    }

    if (cmd === "gate") {
      const target = argv[1] === "smoke" ? resolveSmokeGate(process.env.AR_TARGET_FILE ?? "") : validateGateName(argv[1]);
      const runner = new CargoGateRunner();
      const outcome = await runner.runGate(target, process.env.AR_CWD ?? process.cwd());
      console.log(outcome.ok ? `GATE_PASS ${target}` : `GATE_FAIL ${target} rc=${outcome.code}: ${outcome.detail}`);
      return outcome.code;
    }

    if (cmd === "proxy") {
      const listenPort = validatePort(argv[1]);
      const upstreamPort = validatePort(argv[2]);
      const thinkingBudget = validateNonNegInt(argv[3], "thinking budget");
      const temperature = argv[4] !== undefined ? validateTemperature(argv[4]) : 0.7;
      startProposerProxy({
        listenPort,
        upstreamPort,
        thinkingBudget,
        temperature,
        outDir: process.env.AR_OUT_DIR,
      });
      await new Promise(() => {});
      return 0;
    }

    console.error(
      "usage: cli.ts <calibrate-aa|gate|render-html|validate-report|proxy|--self-test-ec1> [args...]",
    );
    return 2;
  } catch (err) {
    console.error(`paje-ar: ${(err as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));

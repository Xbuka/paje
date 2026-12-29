import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { runEc1SelfTest } from "../src/ar/cli";
import { runPairedBench } from "../src/ar/paired";
import { startProposerProxy } from "../src/ar/proxy";
import { calibrateAA, computeIterationBudget } from "../src/ar/stats";
import { PACK_GATES, type BenchArmPort, type GateRunnerPort } from "../src/ar/types";
import { renderBenchABHtml } from "../src/bench_ab/render_html";
import { validateBenchABReport } from "../src/bench_ab/schema";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

function walkNoPython(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === ".git" || entry === "node_modules" || entry === ".storage") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkNoPython(full, out);
    } else if (entry.endsWith(".py")) {
      out.push(path.relative(REPO_ROOT, full));
    }
  }
  return out;
}

describe("A/A calibration and paired ABBA runner", () => {
  test("matches empirical llm-homelab Run 1 + Run 2c calibration bounds (min_gain=0.0504 rounded, reps=2)", () => {
    const run1And2c = [
      // Run 1 (9 pairs)
      { tree: 75.75, cand: 79.14 },
      { tree: 74.96, cand: 75.65 },
      { tree: 74.68, cand: 75.74 },
      { tree: 71.17, cand: 71.91 },
      { tree: 69.29, cand: 68.90 },
      { tree: 64.15, cand: 67.38 },
      { tree: 66.07, cand: 63.77 },
      { tree: 62.82, cand: 60.63 },
      { tree: 62.28, cand: 60.59 },
      // Run 2c (9 pairs)
      { tree: 90.74, cand: 87.82 },
      { tree: 84.54, cand: 86.16 },
      { tree: 85.06, cand: 84.38 },
      { tree: 84.09, cand: 84.06 },
      { tree: 84.47, cand: 86.85 },
      { tree: 85.24, cand: 82.70 },
      { tree: 83.89, cand: 84.62 },
      { tree: 85.80, cand: 88.53 },
      { tree: 85.47, cand: 86.17 },
    ];
    const cal = calibrateAA(run1And2c);
    expect(cal.pairs).toBe(18);
    // Run 1 pair 6: (67.38 - 64.15) / 64.15 = 0.0503507... -> conservatively rounded to 0.0504.
    expect(cal.minGain).toBe(0.0504);
    expect(cal.aaNoiseBound).toBe(0.0504);
    expect(cal.recommendedReps).toBe(2);
    expect(computeIterationBudget(22, 525, 5.64, 3)).toBe(726);
  });

  test("enforces all 8 confirmation gates, clock drift, and judge_under_classification == 0", async () => {
    const baseArm: BenchArmPort = {
      id: "base",
      async sample() {
        return { metric: 100, gpuMhz: 1180, ok: true };
      },
    };
    const fastArm: BenchArmPort = {
      id: "cand",
      async sample() {
        return { metric: 110, gpuMhz: 1185, ok: true };
      },
    };
    const oneGateFails: GateRunnerPort = {
      async runGate(gate) {
        return { gate, ok: gate !== "v14_verify", code: gate === "v14_verify" ? 1 : 0, detail: "mock" };
      },
    };
    const gateBlocked = await runPairedBench({
      mode: "ab",
      baseline: baseArm,
      candidate: fastArm,
      reps: 3,
      minGain: 0.05,
      aaNoiseBound: 0.05,
      gateRunner: oneGateFails,
    });
    expect(gateBlocked.report.gates_passed).toBe(7);
    expect(gateBlocked.report.gates_total).toBe(PACK_GATES.length);
    expect(gateBlocked.report.decision).toBe("discard");

    const allPass: GateRunnerPort = {
      async runGate(gate) {
        return { gate, ok: true, code: 0, detail: "ok" };
      },
    };
    const underClassBlocked = await runPairedBench({
      mode: "ab",
      baseline: baseArm,
      candidate: fastArm,
      reps: 3,
      minGain: 0.05,
      aaNoiseBound: 0.05,
      gateRunner: allPass,
      judgeUnderClassification: 1,
    });
    expect(underClassBlocked.report.decision).toBe("discard");

    const driftedArm: BenchArmPort = {
      id: "cand-drift",
      async sample() {
        return { metric: 112, gpuMhz: 1050, ok: true };
      },
    };
    const drifted = await runPairedBench({
      mode: "ab",
      baseline: baseArm,
      candidate: driftedArm,
      reps: 2,
      minGain: 0.05,
      aaNoiseBound: 0.05,
      maxClockDrift: 0.03,
      gateRunner: allPass,
    });
    expect(drifted.pairs.every((p) => !p.driftOk)).toBe(true);
    expect(drifted.report.decision).toBe("inconclusive");
  });

  test("EC-1 self-test produces keep + discard and valid bench_ab/1 + safe HTML", async () => {
    const res = await runEc1SelfTest();
    expect(res.keepReport.decision).toBe("keep");
    expect(res.discardReport.decision).toBe("discard");
    expect(res.keepReport.gates_passed).toBe(8);

    const html = renderBenchABHtml(res.keepReport, res.pairs, {
      title: "Test <script>alert(1)</script> Artifact",
      metricName: "decode_tok_s",
      unit: "tok/s",
    });
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
    expect(html).not.toMatch(/\/(?:Users|home)\/[A-Za-z]/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("<svg");
  });
});

describe("bench_ab/1 schema validator and repo invariants", () => {
  test("rejects unknown keys, bad enums, and keep with judge_under_classification >= 1", () => {
    const valid = {
      schema_version: "bench_ab/1",
      generated_at: "2026-12-28T00:00:00Z",
      mode: "ab",
      baseline_id: "main",
      candidate_id: "cand",
      min_gain: 0.05,
      aa_noise_bound: 0.04,
      gates_passed: 8,
      gates_total: 8,
      decision: "keep",
      judge_under_classification: 0,
    };
    expect(validateBenchABReport(valid).decision).toBe("keep");
    expect(() => validateBenchABReport({ ...valid, extra: true })).toThrow();
    expect(() => validateBenchABReport({ ...valid, decision: "ship" })).toThrow();
    expect(() => validateBenchABReport({ ...valid, judge_under_classification: 1 })).toThrow();

    const siblingSchemaPath = path.resolve(REPO_ROOT, "../lago/schemas/bench_ab.schema.json");
    if (existsSync(siblingSchemaPath)) {
      const schema = JSON.parse(readFileSync(siblingSchemaPath, "utf8")) as {
        required: string[];
        properties: Record<string, unknown>;
      };
      for (const req of schema.required) {
        expect(req in valid).toBe(true);
      }
      expect(schema.properties.schema_version).toEqual({ const: "bench_ab/1" });
    }
  });

  test("loopback proposer proxy enforces thinking_budget=0 and diversity augmentation", async () => {
    let seenBody: Record<string, unknown> = {};
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        seenBody = (await req.json()) as Record<string, unknown>;
        return Response.json({ ok: true });
      },
    });
    const proxy = startProposerProxy({
      listenPort: 0,
      upstreamPort: upstream.port as number,
      thinkingBudget: 0,
      temperature: 0.7,
    });
    try {
      const resp = await fetch(`http://127.0.0.1:${proxy.port}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [
            {
              role: "user",
              content:
                "kernel void k_one() {}\n1\t2026-12-26T00:00:00Z\tmodel:1\tREVERT\tmin_gain\t1\t1\t0\t1\t1\tOld hyp",
            },
          ],
        }),
      });
      expect(resp.status).toBe(200);
      expect(seenBody.enable_thinking).toBe(false);
      expect(seenBody.temperature).toBe(0.7);
      const msgs = seenBody.messages as Array<{ content: string }>;
      expect(msgs[0].content).toContain("DO NOT REPEAT");
    } finally {
      proxy.stop();
      upstream.stop(true);
    }
  });

  test("repo invariant: ZERO Python (.py) files in paje", () => {
    expect(walkNoPython(REPO_ROOT)).toEqual([]);
  });
});

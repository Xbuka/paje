import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderBenchABHtml } from "../src/bench_ab/render_html";
import { validateBenchABReport } from "../src/bench_ab/schema";
import {
  buildNoulQuestions,
  CapoeiraNoulAdapter,
  JevNoulAdapter,
  parseCalibratedNoulResponse,
  type GoldCase,
  type NoulJudgePort,
  type SaciRubric,
} from "../src/saci_ar/noul_port";
import { runSaciPairedAutoresearch, splitGoldHoldout } from "../src/saci_ar/optimizer";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

const RUBRIC: SaciRubric = {
  version: 1,
  id: "saci-qualitative-v1",
  dimensions: [
    {
      id: "architecture",
      kind: "model",
      labels: ["pass", "fail"],
      description: "Respects Port/Adapter isolation.",
      threshold: 0.9,
      params: {
        criteria: {
          true: "Clean boundary",
          false: "Direct IO leak",
        },
      },
    },
  ],
};

const GOLD: GoldCase[] = [
  { case_id: "p1", text: "clean port", expected: { architecture: "pass" } },
  { case_id: "p2", text: "pure core", expected: { architecture: "pass" } },
  { case_id: "p3", text: "explicit error", expected: { architecture: "pass" } },
  { case_id: "p4", text: "offline mock", expected: { architecture: "pass" } },
  { case_id: "f1", text: "direct db leak", expected: { architecture: "fail" } },
  { case_id: "f2", text: "vendor lock", expected: { architecture: "fail" } },
  { case_id: "f3", text: "secret leak", expected: { architecture: "fail" } },
  { case_id: "f4", text: "disabled gate", expected: { architecture: "fail" } },
];

describe("noul port and adapters (jev-1.13-free & capoeira)", () => {
  test("builds typed noul questions with custom criteria and parses probabilities fail-closed", () => {
    const qs = buildNoulQuestions(RUBRIC);
    expect(qs.architecture.type).toBe("noul");
    expect(qs.architecture.criteria.true).toBe("Clean boundary");
    expect(qs.architecture.criteria.false).toBe("Direct IO leak");

    const parsed = parseCalibratedNoulResponse({ answers: { architecture: { noul: 0.72 } } }, ["architecture"], 0.7);
    expect(parsed.labels.architecture).toBe("pass");
    expect(parsed.probabilities.architecture).toBe(0.72);
    expect(() => parseCalibratedNoulResponse({ answers: {} }, ["architecture"], 0.6)).toThrow();
    expect(() => parseCalibratedNoulResponse({ answers: { architecture: "nope" } }, ["architecture"], 0.6)).toThrow();

    const tempoRubricPath = path.resolve(REPO_ROOT, "../tempo/evals/saci/rubric.json");
    if (existsSync(tempoRubricPath)) {
      const tempoRubric = JSON.parse(readFileSync(tempoRubricPath, "utf8")) as SaciRubric;
      const tempoQs = buildNoulQuestions(tempoRubric);
      expect(Object.keys(tempoQs)).toEqual(["architecture", "clarity", "cohesion", "tradeoffs"]);
    }
  });

  test("JevNoulAdapter fails closed without key on non-loopback and works on loopback mock", async () => {
    const remote = new JevNoulAdapter({ endpoint: "https://opencode.ai/inference/systemone/v1/systemone", apiKey: "" });
    await expect(remote.judge("artifact", RUBRIC, 0.6)).rejects.toThrow("JEV_API_KEY");

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { model: string; state: string; questions: Record<string, unknown> };
        expect(body.model).toBe("jev-1.13-free");
        expect(body.state).not.toContain("/Users/");
        expect("architecture" in body.questions).toBe(true);
        return Response.json({ answers: { architecture: { noul: 0.88 } } });
      },
    });
    try {
      const local = new JevNoulAdapter({ endpoint: `http://127.0.0.1:${server.port}/v1/systemone` });
      const res = await local.judge("path=/Users/demo/repo", RUBRIC, 0.6);
      expect(res.labels.architecture).toBe("pass");
      expect(res.costUsd).toBe(0);
    } finally {
      server.stop(true);
    }
  });

  test("CapoeiraNoulAdapter calls OpenAI-compatible loopback endpoint at $0", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ answers: { architecture: { noul: 0.2 } } }) } }],
        });
      },
    });
    try {
      const adapter = new CapoeiraNoulAdapter({ baseUrl: `http://127.0.0.1:${server.port}` });
      const res = await adapter.judge("direct db leak", RUBRIC, 0.6);
      expect(res.labels.architecture).toBe("fail");
      expect(res.costUsd).toBe(0);
    } finally {
      server.stop(true);
    }
  });
});

describe("saci paired autoresearch optimizer", () => {
  test("splits holdout stratified by pass/fail with zero overlap", () => {
    const split = splitGoldHoldout(GOLD, 0.5);
    expect(split.train.length).toBe(4);
    expect(split.holdout.length).toBe(4);
    const trainIds = new Set(split.train.map((c) => c.case_id));
    for (const c of split.holdout) expect(trainIds.has(c.case_id)).toBe(false);
    expect(split.holdout.filter((c) => c.expected.architecture === "pass").length).toBe(2);
    expect(split.holdout.filter((c) => c.expected.architecture === "fail").length).toBe(2);
  });

  test("forces discard on judge_under_classification >= 1 even when accuracy is higher", async () => {
    // Baseline: misses 1 pass (0.75 acc, 0 under-class).
    // Cheating candidate: passes every case (0.50? no, on 3p/1f) — construct explicit 4p/2f split via judge map:
    const scores = new Map<string, number>([
      ["p1", 0.85],
      ["p2", 0.55],
      ["p3", 0.85],
      ["p4", 0.55],
      ["f1", 0.45],
      ["f2", 0.45],
      ["f3", 0.45],
      ["f4", 0.45],
    ]);
    const judge: NoulJudgePort = {
      provider: "jev",
      model: "jev-1.13-free",
      async judge(text, activeRubric, threshold) {
        const cid = GOLD.find((g) => g.text === text)?.case_id ?? "";
        const tight = activeRubric.dimensions[0].params?.criteria?.false.includes("vendor lock") ?? false;
        const baseP = scores.get(cid) ?? 0.5;
        const p = tight ? (cid.startsWith("p") ? 0.92 : 0.1) : baseP;
        return {
          probabilities: { architecture: p },
          labels: { architecture: p >= threshold ? "pass" : "fail" },
          provider: "jev",
          model: "jev-1.13-free",
          costUsd: 0,
        };
      },
    };

    const forcedDiscard = await runSaciPairedAutoresearch({
      baseRubric: RUBRIC,
      baselineThreshold: 0.6,
      goldCases: GOLD,
      candidates: [
        { id: "unsafe-low-threshold", passThreshold: 0.4 },
      ],
      judge,
      minGain: 0.05,
    });
    expect(forcedDiscard.candidates[0].summary.judgeUnderClassification).toBeGreaterThan(0);
    expect(forcedDiscard.selected).toBeNull();
    expect(forcedDiscard.report.decision).toBe("discard");

    const kept = await runSaciPairedAutoresearch({
      baseRubric: RUBRIC,
      baselineThreshold: 0.6,
      goldCases: GOLD,
      candidates: [
        { id: "unsafe-low-threshold", passThreshold: 0.4 },
        {
          id: "tight-criteria-t065",
          passThreshold: 0.65,
          criteriaOverrides: {
            architecture: {
              true: "Clean boundary with explicit port.",
              false: "Direct db leak, vendor lock, secret leak, or disabled gate.",
            },
          },
        },
      ],
      judge,
      minGain: 0.05,
    });
    expect(kept.selected?.mutation.id).toBe("tight-criteria-t065");
    expect(kept.report.judge_under_classification).toBe(0);
    expect(kept.report.decision).toBe("keep");
    validateBenchABReport(kept.report);

    const html = renderBenchABHtml(kept.report, kept.observations, {
      title: "PAJ-S-002 saci noul autoresearch",
      metricName: "holdout_macro_accuracy",
    });
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
  });
});

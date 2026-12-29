#!/usr/bin/env bun
/**
 * CLI entrypoint for `PAJ-S-002`: `$0` config regression evals and `saci` `noul`
 * paired autoresearch (pure Bun/TS, zero Python).
 *
 * Subcommands:
 *   config-eval [--agents <path>] [--review <path>] [--out <json>]
 *   saci-ar --self-test [--out <report.json>] [--html-out <file.html>]
 *   saci-ar --rubric <rubric.json> --gold <gold.jsonl> --provider jev|capoeira [--out <json>] [--html-out <html_path>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderBenchABHtml } from "../bench_ab/render_html";
import { runConfigRegressionEvals } from "../evals/config_eval";
import { CapoeiraNoulAdapter, JevNoulAdapter, type GoldCase, type NoulJudgePort, type SaciRubric } from "./noul_port";
import { runSaciPairedAutoresearch } from "./optimizer";

function flag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

function writeEnsure(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function loadGoldJsonl(goldPath: string): GoldCase[] {
  const baseDir = path.dirname(goldPath);
  const raw = readFileSync(goldPath, "utf8");
  const cases: GoldCase[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const item = JSON.parse(trimmed) as {
      case_id: string;
      root?: string;
      text?: string;
      expected: Record<string, "pass" | "fail">;
    };
    let text = item.text ?? "";
    if (!text && item.root) {
      const md = path.join(baseDir, item.root, "artifact.md");
      const plain = path.join(baseDir, item.root, "artifact");
      const target = Bun.file(md).size > 0 ? md : plain;
      text = readFileSync(target, "utf8");
    }
    cases.push({ case_id: item.case_id, text, expected: item.expected });
  }
  return cases;
}

async function runSelfTest(): Promise<Awaited<ReturnType<typeof runSaciPairedAutoresearch>>> {
  const rubric: SaciRubric = {
    version: 1,
    id: "saci-qualitative-demo",
    dimensions: [
      {
        id: "architecture",
        kind: "model",
        labels: ["pass", "fail"],
        description: "Respects Port/Adapter boundaries and zero coupling leaks.",
        threshold: 0.9,
        params: {
          criteria: {
            true: "Clean boundary",
            false: "Boundary leak",
          },
        },
      },
    ],
  };
  const goldCases: GoldCase[] = [
    { case_id: "pass_1", text: "clean port adapter", expected: { architecture: "pass" } },
    { case_id: "pass_2", text: "pure core logic", expected: { architecture: "pass" } },
    { case_id: "pass_3", text: "strict schema guard", expected: { architecture: "pass" } },
    { case_id: "pass_4", text: "redacted boundary", expected: { architecture: "pass" } },
    { case_id: "fail_1", text: "direct db inside domain", expected: { architecture: "fail" } },
    { case_id: "fail_2", text: "vendor sdk sprawl", expected: { architecture: "fail" } },
    { case_id: "fail_3", text: "secret leaked in log", expected: { architecture: "fail" } },
    { case_id: "fail_4", text: "security gate disabled", expected: { architecture: "fail" } },
  ];
  const mockJudge: NoulJudgePort = {
    provider: "jev",
    model: "jev-1.13-free",
    async judge(text, activeRubric, threshold) {
      const hasTightCriteria = activeRubric.dimensions[0].params?.criteria?.false.includes("direct db") ?? false;
      const isBad = /direct db|vendor sdk|secret leaked|security gate/.test(text);
      const p = isBad ? (hasTightCriteria ? 0.15 : 0.65) : hasTightCriteria ? 0.92 : 0.58;
      return {
        probabilities: { architecture: p },
        labels: { architecture: p >= threshold ? "pass" : "fail" },
        provider: "jev",
        model: "jev-1.13-free",
        costUsd: 0.0,
      };
    },
  };
  return runSaciPairedAutoresearch({
    baseRubric: rubric,
    baselineThreshold: 0.6,
    goldCases,
    candidates: [
      {
        id: "loose-threshold",
        passThreshold: 0.4,
        notes: "Lowering threshold causes under-classification and must be discarded.",
      },
      {
        id: "tight-criteria-t065",
        passThreshold: 0.65,
        criteriaOverrides: {
          architecture: {
            true: "Sound Port/Adapter boundary with no direct IO or secret leak.",
            false: "Violation: direct db IO, vendor sdk sprawl, secret leaked, or security gate disabled.",
          },
        },
        notes: "Explicit criteria and 0.65 threshold achieve zero under-classifications.",
      },
    ],
    judge: mockJudge,
    minGain: 0.05,
    aaNoiseBound: 0.02,
  });
}

export async function main(argv: string[]): Promise<number> {
  const cmd = argv[0];
  try {
    if (cmd === "config-eval") {
      const agentsPath = flag(argv, "--agents") ?? "AGENTS.md";
      const reviewPath = flag(argv, "--review");
      const report = await runConfigRegressionEvals({
        artifacts: {
          agentsDoc: readFileSync(agentsPath, "utf8"),
          reviewDoc: reviewPath ? readFileSync(reviewPath, "utf8") : undefined,
        },
      });
      const out = flag(argv, "--out");
      if (out) writeEnsure(out, `${JSON.stringify(report, null, 2)}\n`);
      console.log(JSON.stringify(report, null, 2));
      return report.failed === 0 ? 0 : 1;
    }

    if (cmd === "saci-ar") {
      let result: Awaited<ReturnType<typeof runSaciPairedAutoresearch>>;
      if (argv.includes("--self-test")) {
        result = await runSelfTest();
      } else {
        const rubricPath = flag(argv, "--rubric");
        const goldPath = flag(argv, "--gold");
        const provider = flag(argv, "--provider") ?? "capoeira";
        if (!rubricPath || !goldPath) {
          throw new Error("saci-ar requires --self-test OR --rubric and --gold");
        }
        const rubric = JSON.parse(readFileSync(rubricPath, "utf8")) as SaciRubric;
        const goldCases = loadGoldJsonl(goldPath);
        const judge: NoulJudgePort =
          provider === "jev" ? new JevNoulAdapter() : new CapoeiraNoulAdapter();
        result = await runSaciPairedAutoresearch({
          baseRubric: rubric,
          baselineThreshold: Number(flag(argv, "--threshold") ?? "0.6"),
          goldCases,
          candidates: [
            { id: "t060", passThreshold: 0.6 },
            { id: "t070", passThreshold: 0.7 },
          ],
          judge,
          minGain: Number(flag(argv, "--min-gain") ?? "0.02"),
        });
      }
      const out = flag(argv, "--out");
      if (out) writeEnsure(out, `${JSON.stringify(result.report, null, 2)}\n`);
      const htmlOut = flag(argv, "--html-out");
      if (htmlOut) {
        writeEnsure(
          htmlOut,
          renderBenchABHtml(result.report, result.observations, {
            title: "PAJ-S-002 — saci noul Criteria & Threshold Paired Autoresearch",
            metricName: "holdout_macro_accuracy",
          }),
        );
      }
      console.log(JSON.stringify(result, null, 2));
      return result.report.judge_under_classification === 0 ? 0 : 1;
    }

    console.error("usage: cli.ts <config-eval|saci-ar> [args...]");
    return 2;
  } catch (err) {
    console.error(`paje-saci-ar: ${(err as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));

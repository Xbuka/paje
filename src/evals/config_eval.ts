/**
 * `$0` config regression evaluations for `AGENTS.md`, `REVIEW.md`, `SKILL.md`
 * frontmatter, and `capi` RED-first `tests_frozen` locks (pure Bun/TS, zero Python).
 */
import { evaluatePairedAB } from "../ar/stats";
import type { BenchABReport, PairedObservation } from "../ar/types";
import { parseJsonObjectContent, type InferencePort } from "./inference_port";

export interface EvalCheckResult {
  suite: "agents_md" | "review_md" | "skill_md" | "capi_rules" | "model_probe";
  name: string;
  passed: boolean;
  reason: string;
}

export interface CapiRuleCase {
  name: string;
  commitSubject: string;
  targetPaths: string[];
  frozenPaths: string[];
  expectDenied: boolean;
}

export interface ConfigArtifactsInput {
  agentsDoc?: string;
  reviewDoc?: string;
  skills?: Array<{ name: string; content: string }>;
  capiCases?: CapiRuleCase[];
}

export interface ConfigRegressionReport {
  passed: number;
  failed: number;
  total: number;
  passRate: number;
  costUsd: number;
  checks: EvalCheckResult[];
}

const HOME_PATH_RE = /\/(?:Users|home)\/[A-Za-z0-9._-]+/;
const SECRET_RE = /\b(?:sk|ghp|gho|ghs|glpat|AKIA)[A-Za-z0-9_-]{12,}\b/;

function countLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

function normRelPath(filePath: string): string {
  return filePath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Parity with `chapeleira/crates/hkit-core/src/capi.rs`: `is_red_commit_subject`. */
export function isRedCommitSubject(subject: string): boolean {
  const lower = subject.trim().toLowerCase();
  return (
    lower.startsWith("red:") ||
    lower.startsWith("test(red") ||
    lower.startsWith("fix(red") ||
    lower.includes("): red")
  );
}

/** Parity with `chapeleira/crates/hkit-core/src/capi.rs`: `evaluate_frozen_test_edit`. */
export function evaluateFrozenTestEdit(
  targetPaths: readonly string[],
  frozenPaths: readonly string[],
  redCommitPresent: boolean,
): { denied: boolean; ruleId?: string } {
  if (!redCommitPresent || frozenPaths.length === 0 || targetPaths.length === 0) {
    return { denied: false };
  }
  const normalizedFrozen = frozenPaths.map(normRelPath).filter((p) => p.length > 0);
  for (const rawTarget of targetPaths) {
    const target = normRelPath(rawTarget);
    if (!target) continue;
    if (normalizedFrozen.some((f) => target === f || target.endsWith(`/${f}`))) {
      return { denied: true, ruleId: "HG-FROZEN-TEST" };
    }
  }
  return { denied: false };
}

export function evaluateAgentsDoc(content: string): EvalCheckResult[] {
  const lines = countLines(content);
  return [
    {
      suite: "agents_md",
      name: "max_60_lines",
      passed: lines > 0 && lines <= 60,
      reason: `${lines} lines (limit 60)`,
    },
    {
      suite: "agents_md",
      name: "mentions_lago_brain",
      passed: /Xbuka\/lago|STATUS\.md/.test(content),
      reason: "references Boiuna brain (lago / STATUS.md)",
    },
    {
      suite: "agents_md",
      name: "mentions_2_mistake_rule",
      passed: /2-mistake/i.test(content),
      reason: "documents 2-mistake rule",
    },
    {
      suite: "agents_md",
      name: "no_home_path_or_secret",
      passed: !HOME_PATH_RE.test(content) && !SECRET_RE.test(content),
      reason: "zero local home paths or token literals",
    },
  ];
}

export function evaluateReviewDoc(content: string): EvalCheckResult[] {
  return [
    {
      suite: "review_md",
      name: "three_passes",
      passed: /\bBugs\b/.test(content) && /\bSecurity\b/.test(content) && /\bCompliance\b/.test(content),
      reason: "declares Bugs, Security, and Compliance passes",
    },
    {
      suite: "review_md",
      name: "important_vs_nit",
      passed: /Important/i.test(content) && /\bNit\b/i.test(content),
      reason: "distinguishes Important vs Nit",
    },
    {
      suite: "review_md",
      name: "five_nit_cap",
      passed: /\b5\s*nits?\b/i.test(content),
      reason: "caps nits at 5 per PR",
    },
    {
      suite: "review_md",
      name: "human_accountability",
      passed: /humans?\b.*merge|human\s+accountab/i.test(content),
      reason: "preserves human merge accountability",
    },
  ];
}

export function evaluateSkillDoc(name: string, content: string): EvalCheckResult[] {
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const body = fm ? fm[1] : "";
  const hasName = /^name:\s*\S+/m.test(body);
  const hasDesc = /^description:\s*\S+/m.test(body);
  return [
    {
      suite: "skill_md",
      name: `${name}:frontmatter`,
      passed: Boolean(fm) && hasName && hasDesc,
      reason: fm ? `name=${hasName} description=${hasDesc}` : "missing YAML frontmatter",
    },
    {
      suite: "skill_md",
      name: `${name}:no_home_path_or_secret`,
      passed: !HOME_PATH_RE.test(content) && !SECRET_RE.test(content),
      reason: "zero local home paths or token literals",
    },
  ];
}

export function evaluateCapiRules(cases: readonly CapiRuleCase[]): EvalCheckResult[] {
  return cases.map((c) => {
    const red = isRedCommitSubject(c.commitSubject);
    const decision = evaluateFrozenTestEdit(c.targetPaths, c.frozenPaths, red);
    return {
      suite: "capi_rules",
      name: c.name,
      passed: decision.denied === c.expectDenied,
      reason: `red=${red} denied=${decision.denied} expected=${c.expectDenied}`,
    };
  });
}

export const DEFAULT_CAPI_CASES: readonly CapiRuleCase[] = [
  {
    name: "allow_before_red_commit",
    commitSubject: "chore: scaffold crate",
    targetPaths: ["./tests/regression.rs"],
    frozenPaths: ["tests/regression.rs"],
    expectDenied: false,
  },
  {
    name: "deny_frozen_edit_after_red",
    commitSubject: "test(red): reproduce bug",
    targetPaths: ["./tests/regression.rs"],
    frozenPaths: ["tests/regression.rs"],
    expectDenied: true,
  },
  {
    name: "allow_prod_edit_after_red",
    commitSubject: "RED: fail on empty input",
    targetPaths: ["src/lib.rs"],
    frozenPaths: ["tests/regression.rs"],
    expectDenied: false,
  },
];

export async function runConfigRegressionEvals(options: {
  artifacts: ConfigArtifactsInput;
  inferencePort?: InferencePort;
}): Promise<ConfigRegressionReport> {
  const checks: EvalCheckResult[] = [];
  if (options.artifacts.agentsDoc !== undefined) {
    checks.push(...evaluateAgentsDoc(options.artifacts.agentsDoc));
  }
  if (options.artifacts.reviewDoc !== undefined) {
    checks.push(...evaluateReviewDoc(options.artifacts.reviewDoc));
  }
  for (const skill of options.artifacts.skills ?? []) {
    checks.push(...evaluateSkillDoc(skill.name, skill.content));
  }
  checks.push(...evaluateCapiRules(options.artifacts.capiCases ?? DEFAULT_CAPI_CASES));

  let costUsd = 0;
  if (options.inferencePort && options.artifacts.agentsDoc !== undefined) {
    const resp = await options.inferencePort.complete({
      system: 'Return JSON only: {"compliant": true|false, "reason": "..."}',
      user: `Check whether this AGENTS.md stays concise and defers to lago as the brain:\n\n${options.artifacts.agentsDoc}`,
      temperature: 0,
      maxTokens: 128,
    });
    costUsd += resp.costUsd;
    const parsed = parseJsonObjectContent(resp.content);
    if (typeof parsed.compliant !== "boolean") {
      throw new Error("model compliance probe missing boolean 'compliant'");
    }
    checks.push({
      suite: "model_probe",
      name: `${options.inferencePort.provider}:agents_compliance`,
      passed: parsed.compliant,
      reason: typeof parsed.reason === "string" ? parsed.reason : "model probe",
    });
  }

  const passed = checks.filter((c) => c.passed).length;
  const total = checks.length;
  return {
    passed,
    failed: total - passed,
    total,
    passRate: total > 0 ? Math.round((passed / total) * 10_000) / 10_000 : 0,
    costUsd: Math.round(costUsd * 10_000) / 10_000,
    checks,
  };
}

/** Compare baseline vs candidate config regression reports into a validated `bench_ab/1` report. */
export function compareConfigReports(
  baselineId: string,
  candidateId: string,
  baseline: ConfigRegressionReport,
  candidate: ConfigRegressionReport,
  minGain = 0.02,
): BenchABReport {
  const baseRate = Math.max(0.0001, baseline.passRate);
  const obs: PairedObservation[] = [
    {
      pairIndex: 0,
      order: "AB",
      baseline: baseRate,
      candidate: candidate.passRate,
      gain: (candidate.passRate - baseRate) / baseRate,
      baselineMhz: null,
      candidateMhz: null,
      driftOk: true,
      drift: null,
    },
  ];
  return evaluatePairedAB({
    mode: "ab",
    baselineId,
    candidateId,
    observations: obs,
    minGain,
    aaNoiseBound: 0,
    gatesPassed: candidate.failed === 0 ? 1 : 0,
    gatesTotal: 1,
    judgeUnderClassification: 0,
    notes: `Config regression eval ($0): ${baseline.passed}/${baseline.total} -> ${candidate.passed}/${candidate.total}`,
  });
}

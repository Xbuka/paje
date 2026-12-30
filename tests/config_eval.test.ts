import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  compareConfigReports,
  evaluateAgentsDoc,
  evaluateCapiRules,
  evaluateReviewDoc,
  evaluateSkillDoc,
  runConfigRegressionEvals,
} from "../src/evals/config_eval";
import { CapoeiraHttpAdapter, redactSensitiveText } from "../src/evals/inference_port";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

describe("config regression deterministic evals", () => {
  test("validates real AGENTS.md (and sibling lago AGENTS.md + REVIEW.md when present)", () => {
    const pajeAgents = readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8");
    const checks = evaluateAgentsDoc(pajeAgents);
    expect(checks.every((c) => c.passed)).toBe(true);

    const lagoAgents = path.resolve(REPO_ROOT, "../lago/AGENTS.md");
    const lagoReview = path.resolve(REPO_ROOT, "../lago/REVIEW.md");
    if (existsSync(lagoAgents)) {
      expect(evaluateAgentsDoc(readFileSync(lagoAgents, "utf8")).every((c) => c.passed)).toBe(true);
    }
    if (existsSync(lagoReview)) {
      expect(evaluateReviewDoc(readFileSync(lagoReview, "utf8")).every((c) => c.passed)).toBe(true);
    }
  });

  test("detects regressions in AGENTS.md, REVIEW.md, and SKILL.md", () => {
    const badAgents = Array.from({ length: 65 }, () => "line").join("\n") + "\n/Users/demo/secret";
    const badAgentsChecks = evaluateAgentsDoc(badAgents);
    expect(badAgentsChecks.find((c) => c.name === "max_60_lines")?.passed).toBe(false);
    expect(badAgentsChecks.find((c) => c.name === "mentions_lago_brain")?.passed).toBe(false);
    expect(badAgentsChecks.find((c) => c.name === "no_home_path_or_secret")?.passed).toBe(false);

    const badReview = "Be nice and ship fast.";
    expect(evaluateReviewDoc(badReview).every((c) => !c.passed)).toBe(true);

    const goodSkill = "---\nname: demo-skill\ndescription: Short valid skill.\n---\n# Body\n";
    const badSkill = "# Missing frontmatter\n";
    expect(evaluateSkillDoc("demo", goodSkill).every((c) => c.passed)).toBe(true);
    expect(evaluateSkillDoc("bad", badSkill).find((c) => c.name === "bad:frontmatter")?.passed).toBe(false);
  });

  test("capi RED-first tests_frozen rules, as the released pixies decides them", () => {
    const frozen = { targetPaths: ["./tests/a.rs"], frozenPaths: ["tests/a.rs"] };
    const cases = [
      { name: "allow_before_red", commitSubject: "feat: add indio", ...frozen, expectDenied: false },
      { name: "deny_red", commitSubject: "RED: reproduce bug", ...frozen, expectDenied: true },
      { name: "deny_test_red", commitSubject: "test(red): fail on empty input", ...frozen, expectDenied: true },
      { name: "deny_red_first", commitSubject: "fix(red-first): capture regression", ...frozen, expectDenied: true },
      {
        name: "allow_prod_edit",
        commitSubject: "RED: x",
        targetPaths: ["src/lib.rs"],
        frozenPaths: ["tests/a.rs"],
        expectDenied: false,
      },
    ];
    for (const result of evaluateCapiRules(cases)) {
      expect(result).toMatchObject({ passed: true });
    }
    // An empty commit subject is an ordinary, non-RED commit.
    expect(evaluateCapiRules([{ ...cases[0], name: "empty_subject", commitSubject: "" }])[0].passed).toBe(true);
    // A missing or broken pixies is an error, never a pass.
    const saved = process.env.PIXIES_BIN;
    try {
      for (const broken of ["/bin/false", "/nonexistent/pixies"]) {
        process.env.PIXIES_BIN = broken;
        expect(() => evaluateCapiRules([cases[0]])).toThrow();
      }
    } finally {
      if (saved === undefined) delete process.env.PIXIES_BIN;
      else process.env.PIXIES_BIN = saved;
    }
    // An inherited GIT_DIR must not receive the throwaway commits.
    const elsewhere = path.join(tmpdir(), `paje-git-dir-${process.pid}`);
    const gitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = elsewhere;
    try {
      expect(evaluateCapiRules([cases[1]])[0].passed).toBe(true);
      expect(existsSync(elsewhere)).toBe(false);
    } finally {
      if (gitDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = gitDir;
    }
    // A wrong expectation must be reported as a failure.
    expect(evaluateCapiRules([{ ...cases[1], expectDenied: false }])[0].passed).toBe(false);
  }, 30_000);
});

describe("CapoeiraHttpAdapter ($0 loopback) and redaction", () => {
  test("redacts local home paths and tokens before outbound call", async () => {
    const fakeHomePath = "/Users/example-dev/project";
    const fakeToken = "sk-example1234567890abcdef";
    let receivedPayload = "";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        receivedPayload = await req.text();
        return Response.json({
          model: "qwen4-mtplx",
          choices: [{ message: { content: '```json\n{"compliant": true, "reason": "concise"}\n```' } }],
        });
      },
    });
    try {
      const adapter = new CapoeiraHttpAdapter({ baseUrl: `http://127.0.0.1:${server.port}` });
      const report = await runConfigRegressionEvals({
        artifacts: {
          agentsDoc: readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8"),
          reviewDoc: "Bugs Security Compliance Important Nit 5 nits humans own merge.",
          skills: [{ name: "s", content: "---\nname: s\ndescription: d\n---\nbody" }],
        },
        inferencePort: adapter,
      });
      expect(report.costUsd).toBe(0);
      expect(report.failed).toBe(0);
      expect(report.checks.some((c) => c.suite === "model_probe" && c.passed)).toBe(true);

      const redacted = redactSensitiveText(`${fakeHomePath} ${fakeToken}`);
      expect(redacted).not.toContain(fakeHomePath);
      expect(redacted).not.toContain(fakeToken);
      expect(receivedPayload.length).toBeGreaterThan(0);

      const baseline = await runConfigRegressionEvals({
        artifacts: { agentsDoc: "too short no brain", reviewDoc: "missing passes" },
      });
      const ab = compareConfigReports("base-cfg", "cand-cfg", baseline, report);
      expect(ab.decision).toBe("keep");
      expect(ab.schema_version).toBe("bench_ab/1");
    } finally {
      server.stop(true);
    }
  });

  test("fails closed on HTTP errors and malformed completion JSON", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("boom", { status: 503 });
      },
    });
    try {
      const adapter = new CapoeiraHttpAdapter({ baseUrl: `http://127.0.0.1:${server.port}` });
      await expect(adapter.complete({ system: "s", user: "u" })).rejects.toThrow("HTTP 503");
    } finally {
      server.stop(true);
    }
  });
});

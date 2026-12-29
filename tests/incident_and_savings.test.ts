import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadEvalSlots, toEvalSlot } from "../src/incident/loader";
import { evaluateSavings, type TaskPair } from "../src/routing/savings";

const canonical = JSON.parse(readFileSync(path.join(import.meta.dir, "fixtures/control_band_3sigma.json"), "utf8"));
const event = { ...canonical, incident_to_eval_id: "incident-1" };

describe("incident-to-eval gate", () => {
  test("registers each 3sigma incident once and ignores lower tiers", () => {
    const low = { ...event, tier: "1sigma", action: "log" };
    const queue = [event, event, low].map((e) => JSON.stringify(e)).join("\n");
    expect(loadEvalSlots(queue).map((s) => s.id)).toEqual([event.incident_to_eval_id]);
  });

  test("fails closed on a missing incident id or a broken event", () => {
    // The canonical lago fixture is schema valid with a null id; the gate still refuses it.
    expect(() => toEvalSlot(canonical)).toThrow("incident_to_eval_id");
    for (const bad of [
      { ...event, incident_to_eval_id: null },
      { ...event, incident_to_eval_id: " " },
      { ...event, action: "log" },
      { ...event, tier: "4sigma" },
      { ...event, metric: "other" },
      { ...event, schema_version: "x" },
    ]) {
      expect(() => toEvalSlot(bad)).toThrow();
    }
    expect(() => loadEvalSlots("not json")).toThrow();
  });
});

const pairs = (n: number, over: (i: number) => Partial<TaskPair> = () => ({})): TaskPair[] =>
  Array.from({ length: n }, (_, i) => ({
    taskId: `t${i}`,
    baseline: { cost: 10, unit: "usd", passed: true },
    routed: { cost: 4, unit: "usd", passed: true },
    ...over(i),
  }));

const options = { baselineId: "unrouted", candidateId: "ladder", generatedAt: "2026-12-29T00:00:00Z" };

describe("EC-1 savings verdict", () => {
  test("keeps measured savings without regression", () => {
    const verdict = evaluateSavings(pairs(8), options);
    expect(verdict.routingCostSavingsPct).toBeCloseTo(60);
    expect(verdict.report.decision).toBe("keep");
  });

  test("discards a regression or no savings, and is inconclusive with few pairs", () => {
    const failing = pairs(8, (i) => (i === 0 ? { routed: { cost: 1, unit: "usd", passed: false } } : {}));
    expect(evaluateSavings(failing, options).report.decision).toBe("discard");
    const dearer = pairs(8, () => ({ routed: { cost: 11, unit: "usd", passed: true } }));
    expect(evaluateSavings(dearer, options).report.decision).toBe("discard");
    expect(evaluateSavings(pairs(3), options).report.decision).toBe("inconclusive");
  });

  test("never invents or mixes costs", () => {
    for (const routed of [
      { cost: Number.NaN, unit: "usd", passed: true },
      { cost: 1, unit: "local_zero", passed: true },
    ]) {
      expect(() => evaluateSavings(pairs(8, () => ({ routed })), options)).toThrow();
    }
    expect(() => evaluateSavings([], options)).toThrow();
  });
});

/**
 * Incident-to-eval gate: turns `control_band_event/1` 3 sigma incidents into
 * regression eval slots. Fails closed on anything it cannot trace.
 */

export interface EvalSlot {
  id: string;
  metric: string;
  eventId: string;
  detectedAt: string;
}

const METRICS = new Set([
  "ci_test_failure_rate",
  "defect_recurrence_rate",
  "post_deploy_5xx_rate",
  "owner_interventions_per_verified_change",
  "quota_per_verified_change",
]);

function text(event: Record<string, unknown>, key: string): string {
  const value = event[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`control_band_event/1 needs ${key}`);
  }
  return value;
}

/** Return the slot for a 3 sigma event, or null for tiers that need no eval. */
export function toEvalSlot(raw: unknown): EvalSlot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("control_band_event/1 must be a JSON object");
  }
  const event = raw as Record<string, unknown>;
  if (event.schema_version !== "control_band_event/1") {
    throw new Error("unsupported control band schema_version");
  }
  const tier = text(event, "tier");
  if (tier !== "3sigma") {
    if (["within_band", "insufficient_data", "1sigma", "2sigma"].includes(tier)) return null;
    throw new Error(`unknown tier: ${tier}`);
  }
  if (event.action !== "propose" || event.incident_to_eval_required !== true) {
    throw new Error("a 3sigma event must propose and require an eval");
  }
  const metric = text(event, "metric");
  if (!METRICS.has(metric)) throw new Error(`unknown metric: ${metric}`);
  return {
    id: text(event, "incident_to_eval_id"),
    metric,
    eventId: text(event, "event_id"),
    detectedAt: text(event, "detected_at"),
  };
}

/** Load a JSONL incident queue; repeated incident ids register once. */
export function loadEvalSlots(jsonl: string): EvalSlot[] {
  const slots = new Map<string, EvalSlot>();
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    const slot = toEvalSlot(JSON.parse(line));
    if (slot) slots.set(slot.id, slot);
  }
  return [...slots.values()];
}

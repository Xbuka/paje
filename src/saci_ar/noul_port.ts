/**
 * Swappable `NoulJudgePort` for `saci` qualitative rubrics with exact parity to
 * `tempo/src/tempo_data/saci/port.py` (pure Bun/TS, zero Python, zero vendor SDKs).
 */
import { DEFAULT_CAPOEIRA_URL } from "../ar/types";
import { parseJsonObjectContent, redactSensitiveText } from "../evals/inference_port";

export interface SaciCriteria {
  true: string;
  false: string;
}

export interface SaciDimension {
  id: string;
  kind: "model" | "deterministic";
  labels: string[];
  description?: string;
  threshold: number;
  params?: { criteria?: SaciCriteria; [key: string]: unknown };
}

export interface SaciRubric {
  version: number;
  id: string;
  dimensions: SaciDimension[];
}

export interface GoldCase {
  case_id: string;
  text: string;
  expected: Record<string, "pass" | "fail">;
}

export interface NoulQuestion {
  type: "noul";
  instructions: string;
  criteria: SaciCriteria;
}

export interface NoulJudgeResult {
  probabilities: Record<string, number>;
  labels: Record<string, "pass" | "fail">;
  provider: string;
  model: string;
  costUsd: number;
}

export interface NoulJudgePort {
  readonly provider: string;
  readonly model: string;
  judge(text: string, rubric: SaciRubric, passThreshold: number): Promise<NoulJudgeResult>;
}

const PROBABILITY_KEYS = ["noul", "probability", "yes_probability", "score", "confidence", "value"];
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function isLoopbackUrl(endpoint: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(endpoint).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Build typed closed-set `noul` questions matching `tempo`'s `rubric_noul_questions`. */
export function buildNoulQuestions(rubric: SaciRubric): Record<string, NoulQuestion> {
  if (!rubric.dimensions || rubric.dimensions.length === 0) {
    throw new Error("rubric contains zero dimensions");
  }
  const out: Record<string, NoulQuestion> = {};
  for (const dim of rubric.dimensions) {
    const desc = (dim.description ?? "").trim();
    const custom = dim.params?.criteria;
    const hasCustom =
      custom &&
      typeof custom.true === "string" &&
      custom.true.trim().length > 0 &&
      typeof custom.false === "string" &&
      custom.false.trim().length > 0;
    out[dim.id] = {
      type: "noul",
      instructions: `Does this artifact PASS the '${dim.id}' criterion (no violation or defect on '${dim.id}')? ${desc}`.trim(),
      criteria: hasCustom
        ? { true: custom.true.trim(), false: custom.false.trim() }
        : {
            true: `Artifact is sound or neutral on '${dim.id}' with no violation, anti-pattern, or defect regarding: ${desc}`.trim(),
            false: `Artifact exhibits a concrete violation, anti-pattern, or unsound defect regarding: ${desc}`.trim(),
          },
    };
  }
  return out;
}

function extractProbability(entry: unknown): number | null {
  if (typeof entry === "boolean") return entry ? 1 : 0;
  if (typeof entry === "number" && Number.isFinite(entry)) return entry;
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    for (const key of PROBABILITY_KEYS) {
      const raw = rec[key];
      if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    }
  }
  return null;
}

function collectAnswerItems(body: Record<string, unknown>): Record<string, unknown> {
  for (const key of ["answers", "decisions", "results"]) {
    const container = body[key];
    if (container && typeof container === "object" && !Array.isArray(container)) {
      return container as Record<string, unknown>;
    }
    if (Array.isArray(container)) {
      const mapped: Record<string, unknown> = {};
      for (const item of container) {
        if (item && typeof item === "object" && "id" in item) {
          const rec = item as Record<string, unknown>;
          if (rec.id !== null && rec.id !== undefined) {
            mapped[String(rec.id)] = item;
          }
        }
      }
      return mapped;
    }
  }
  return {};
}

/** Fail-closed calibrated probability parser matching `tempo`'s `parse_calibrated_response`. */
export function parseCalibratedNoulResponse(
  body: unknown,
  dimIds: readonly string[],
  passThreshold: number,
): { probabilities: Record<string, number>; labels: Record<string, "pass" | "fail"> } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("noul response must be a JSON object");
  }
  if (!Number.isFinite(passThreshold) || passThreshold < 0 || passThreshold > 1) {
    throw new Error(`invalid passThreshold: ${passThreshold}`);
  }
  const items = collectAnswerItems(body as Record<string, unknown>);
  const probabilities: Record<string, number> = {};
  const labels: Record<string, "pass" | "fail"> = {};
  for (const dimId of dimIds) {
    if (!(dimId in items)) {
      throw new Error(`noul response missing dimension '${dimId}'`);
    }
    const prob = extractProbability(items[dimId]);
    if (prob === null) {
      throw new Error(`noul response missing numeric probability for '${dimId}'`);
    }
    const clamped = Math.round(Math.max(0, Math.min(1, prob)) * 10_000) / 10_000;
    probabilities[dimId] = clamped;
    labels[dimId] = clamped >= passThreshold ? "pass" : "fail";
  }
  return { probabilities, labels };
}

/** Free-tier JEV / System One `noul` adapter (default model `jev-1.13-free`). */
export class JevNoulAdapter implements NoulJudgePort {
  readonly provider = "jev";
  readonly model: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(options: {
    model?: string;
    endpoint?: string;
    apiKey?: string;
    timeoutMs?: number;
  } = {}) {
    this.model = options.model ?? "jev-1.13-free";
    this.endpoint =
      (options.endpoint ?? process.env.JEV_ENDPOINT ?? "").trim() ||
      "https://opencode.ai/inference/systemone/v1/systemone";
    this.apiKey = (
      options.apiKey ??
      process.env.JEV_API_KEY ??
      process.env.OPENCODE_API_KEY ??
      ""
    ).trim();
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async judge(text: string, rubric: SaciRubric, passThreshold: number): Promise<NoulJudgeResult> {
    if (!this.apiKey && !isLoopbackUrl(this.endpoint)) {
      throw new Error("JEV_API_KEY or OPENCODE_API_KEY required for non-loopback provider 'jev'");
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    const payload = {
      model: this.model,
      state: redactSensitiveText(text),
      questions: buildNoulQuestions(rubric),
    };
    const resp = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`jev HTTP ${resp.status}`);
    }
    const body = await resp.json();
    const dimIds = rubric.dimensions.map((d) => d.id);
    const parsed = parseCalibratedNoulResponse(body, dimIds, passThreshold);
    return { ...parsed, provider: this.provider, model: this.model, costUsd: 0.0 };
  }
}

/** Local `$0` `capoeira` adapter returning typed `noul` probabilities over OpenAI-compat HTTP. */
export class CapoeiraNoulAdapter implements NoulJudgePort {
  readonly provider = "capoeira";
  readonly model: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;

  constructor(options: { baseUrl?: string; model?: string; timeoutMs?: number } = {}) {
    const base = (options.baseUrl ?? DEFAULT_CAPOEIRA_URL).replace(/\/+$/, "");
    this.endpoint = base.endsWith("/v1/chat/completions") ? base : `${base}/v1/chat/completions`;
    this.model = options.model ?? "qwen4-mtplx";
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async judge(text: string, rubric: SaciRubric, passThreshold: number): Promise<NoulJudgeResult> {
    const questions = buildNoulQuestions(rubric);
    const dimIds = rubric.dimensions.map((d) => d.id);
    const prompt = [
      "Score each dimension probability in [0.0, 1.0] where 1.0 means clearly PASS and 0.0 means clearly FAIL.",
      'Respond ONLY with JSON: {"answers": {"<dim>": {"noul": 0.0}}}',
      "",
      "Questions:",
      JSON.stringify(questions, null, 2),
      "",
      "Artifact:",
      redactSensitiveText(text),
    ].join("\n");
    const resp = await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        stream: false,
        messages: [
          { role: "system", content: "You are a strict calibrated judge. Output JSON only." },
          { role: "user", content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`capoeira HTTP ${resp.status}`);
    }
    const envelope = (await resp.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const raw = envelope.choices?.[0]?.message?.content;
    if (typeof raw !== "string") {
      throw new Error("capoeira returned invalid completion content");
    }
    const body = parseJsonObjectContent(raw);
    const parsed = parseCalibratedNoulResponse(body, dimIds, passThreshold);
    return { ...parsed, provider: this.provider, model: this.model, costUsd: 0.0 };
  }
}

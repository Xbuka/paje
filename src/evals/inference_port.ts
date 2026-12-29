/**
 * Swappable `$0` InferencePort with centralized secret/path redaction and
 * `CapoeiraHttpAdapter` targeting `capoeira` on loopback port 8011 (zero Ollama,
 * zero vendor SDKs, zero Python).
 */
import { DEFAULT_CAPOEIRA_URL } from "../ar/types";

export interface InferenceRequest {
  system: string;
  user: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface InferenceResponse {
  content: string;
  model: string;
  costUsd: number;
  latencyMs: number;
}

export interface InferencePort {
  readonly provider: string;
  readonly model: string;
  complete(request: InferenceRequest): Promise<InferenceResponse>;
}

const TOKEN_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|ghp|gho|ghs|glpat|AKIA)[A-Za-z0-9_-]{12,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
];

const HOME_PATH_RE = /\/(?:Users|home)\/[A-Za-z0-9._-]+/g;

/** Redact local home paths and token-shaped literals centrally before any HTTP call. */
export function redactSensitiveText(input: string): string {
  let out = input.replace(HOME_PATH_RE, "~");
  for (const pattern of TOKEN_PATTERNS) {
    out = out.replace(pattern, "[REDACTED]");
  }
  return out;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return match ? match[1].trim() : trimmed;
}

export function parseJsonObjectContent(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stripJsonFences(raw));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("inference response content must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

export interface CapoeiraAdapterOptions {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  timeoutMs?: number;
}

/** OpenAI-compatible HTTP adapter targeting Boiuna's local `$0` `capoeira` engine. */
export class CapoeiraHttpAdapter implements InferencePort {
  readonly provider = "capoeira";
  readonly model: string;
  private readonly endpoint: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(options: CapoeiraAdapterOptions = {}) {
    const base = (options.baseUrl ?? DEFAULT_CAPOEIRA_URL).replace(/\/+$/, "");
    this.endpoint = base.endsWith("/v1/chat/completions") ? base : `${base}/v1/chat/completions`;
    this.model = options.model ?? "qwen4-mtplx";
    this.apiKey = (options.apiKey ?? process.env.LOCAL_ENGINE_KEY ?? "").trim();
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async complete(request: InferenceRequest): Promise<InferenceResponse> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    const payload = {
      model: request.model ?? this.model,
      temperature: request.temperature ?? 0,
      max_tokens: request.maxTokens ?? 256,
      stream: false,
      messages: [
        { role: "system", content: redactSensitiveText(request.system) },
        { role: "user", content: redactSensitiveText(request.user) },
      ],
    };
    const started = performance.now();
    const resp = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`capoeira HTTP ${resp.status}`);
    }
    const envelope = (await resp.json()) as {
      model?: unknown;
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = envelope.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length === 0) {
      throw new Error("capoeira returned empty or invalid completion content");
    }
    return {
      content,
      model: typeof envelope.model === "string" ? envelope.model : payload.model,
      costUsd: 0.0,
      latencyMs: Math.round((performance.now() - started) * 100) / 100,
    };
  }
}

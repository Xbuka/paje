/**
 * Pure validators, clock-drift guard, sample evaluators, diversity prompt helpers,
 * and sanitized prompt capture ported from `llm-homelab/bench/autoresearch/ar.ts`.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_MAX_CLOCK_DRIFT,
  PACK_GATE_SET,
  type BenchSampleResult,
} from "./types";

const LEDGER_ROW_RE = /^(\d+)\t\d{4}-[^\t]+\tmodel:\d+\t([^\n]*)$/gm;
const KERNEL_DECL_RE = /\bkernel\s+void\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;

export function resolveSmokeGate(targetFile: string): string {
  const norm = targetFile.replace(/\\/g, "/");
  if (norm.includes("src/verify/")) return "v14_verify";
  if (norm.includes("src/spec/")) return "v13b_mtp";
  return "v9_e2e";
}

export function checkClockDrift(
  mhzA: number | null,
  mhzB: number | null,
  maxDrift = DEFAULT_MAX_CLOCK_DRIFT,
): { ok: boolean; drift: number | null } {
  if (
    mhzA === null ||
    mhzB === null ||
    !Number.isFinite(mhzA) ||
    !Number.isFinite(mhzB) ||
    mhzA <= 0 ||
    mhzB <= 0
  ) {
    return { ok: true, drift: null };
  }
  const drift = Math.abs(mhzA - mhzB) / mhzA;
  return { ok: drift <= maxDrift, drift };
}

export function parseGpuFreqActiveMhz(csv: string): number | null {
  const active: number[] = [];
  const positive: number[] = [];
  for (const rawLine of csv.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("unix_ms,")) continue;
    const cols = line.split(",");
    if (cols.length < 3) continue;
    const activePct = Number(cols[1]);
    const avgMhz = Number(cols[2]);
    if (!Number.isFinite(avgMhz) || avgMhz <= 0) continue;
    positive.push(avgMhz);
    if (Number.isFinite(activePct) && activePct >= 20) {
      active.push(avgMhz);
    }
  }
  const sample = active.length > 0 ? active : positive;
  if (sample.length === 0) return null;
  const mean = sample.reduce((acc, v) => acc + v, 0) / sample.length;
  return Math.round(mean * 10) / 10;
}

export function evaluateGpuTsSample(
  doc: Record<string, unknown>,
  minMhz: number,
  arm: string,
  csvGpuMhz: number | null,
): BenchSampleResult {
  if (doc.power !== "AC Power" || doc.valid !== true) {
    return { ok: false, reason: "not_ac_power" };
  }
  const rawDocMhz = doc.gpu_mhz;
  const mhz =
    csvGpuMhz !== null && Number.isFinite(csvGpuMhz) && csvGpuMhz > 0
      ? csvGpuMhz
      : typeof rawDocMhz === "number" && Number.isFinite(rawDocMhz) && rawDocMhz > 0
        ? rawDocMhz
        : null;
  if (mhz !== null && mhz < minMhz) {
    return {
      ok: false,
      retry: true,
      reason: `gpu_clock_below_floor:${mhz.toFixed(1)}<${minMhz.toFixed(1)}`,
    };
  }
  const tokS = doc.verify3_tok_s_gpu;
  const gpuMs = doc.verify3_gpu_ms;
  if (
    typeof tokS !== "number" ||
    !Number.isFinite(tokS) ||
    tokS <= 0 ||
    typeof gpuMs !== "number" ||
    !Number.isFinite(gpuMs) ||
    gpuMs <= 0
  ) {
    return { ok: false, reason: "missing_gpu_ts_metric" };
  }
  return {
    ok: true,
    payload: {
      verify3_tok_s_gpu: Math.round(tokS * 1000) / 1000,
      verify3_gpu_ms: Math.round(gpuMs * 10_000) / 10_000,
      gpu_mhz: mhz !== null ? Math.round(mhz * 10) / 10 : null,
      arm,
    },
  };
}

export function evaluateBenchSample(
  doc: Record<string, unknown>,
  ctx: string,
  minMhz: number,
  arm: string,
): BenchSampleResult {
  const ctxMap = doc.ctx as Record<string, Record<string, unknown>> | undefined;
  const entry = ctxMap?.[ctx];
  if (!entry || entry.all_ok !== true) {
    return { ok: false, reason: "decode_not_ok" };
  }
  if (doc.power !== "AC Power" || doc.valid !== true) {
    return { ok: false, reason: "not_ac_power" };
  }
  const rawMhz = doc.gpu_mhz_active_mean;
  const mhz = typeof rawMhz === "number" && Number.isFinite(rawMhz) ? rawMhz : null;
  if (mhz !== null && mhz < minMhz) {
    return {
      ok: false,
      retry: true,
      reason: `gpu_clock_below_floor:${mhz.toFixed(1)}<${minMhz.toFixed(1)}`,
    };
  }
  const decodeTokS = entry.median_decode_tok_s;
  const ttftS = entry.median_ttft_s;
  if (typeof decodeTokS !== "number" || typeof ttftS !== "number") {
    return { ok: false, reason: "missing_metric" };
  }
  return {
    ok: true,
    payload: {
      decode_tok_s: decodeTokS,
      ttft_s: ttftS,
      gpu_mhz: mhz !== null ? Math.round(mhz * 10) / 10 : null,
      ctx,
      arm,
    },
  };
}

export function validateGateName(name: string | undefined): string {
  if (!name || !PACK_GATE_SET.has(name)) {
    throw new Error(`invalid gate name: ${name ?? ""}`);
  }
  return name;
}

export function validatePort(raw: string | undefined, maxPort = 65535): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error(`invalid port: ${raw ?? ""}`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > maxPort) {
    throw new Error(`port out of range (1..${maxPort}): ${port}`);
  }
  return port;
}

export function validateNonNegInt(raw: string | undefined, label: string): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error(`invalid ${label}: ${raw ?? ""}`);
  }
  return Number(raw);
}

export function validateTemperature(raw: string | undefined): number {
  if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) {
    throw new Error(`invalid temperature: ${raw ?? ""}`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 2) {
    throw new Error(`temperature out of range (0..2): ${value}`);
  }
  return value;
}

export function armTargetDir(cwd: string, baseTargetDir?: string): string | undefined {
  if (!baseTargetDir) return undefined;
  const trimmed = baseTargetDir.replace(/\/+$/, "");
  return path.join(trimmed, path.basename(cwd));
}

export function extractPriorHypotheses(prompt: string): string[] {
  const hyps: string[] = [];
  LEDGER_ROW_RE.lastIndex = 0;
  for (const match of prompt.matchAll(LEDGER_ROW_RE)) {
    const cols = match[0].split("\t");
    if (cols.length >= 11) {
      const hyp = cols[10].trim();
      if (hyp && !hyps.includes(hyp)) hyps.push(hyp);
    }
  }
  return hyps;
}

export function countPriorLedgerRows(prompt: string): number {
  LEDGER_ROW_RE.lastIndex = 0;
  let count = 0;
  for (const _ of prompt.matchAll(LEDGER_ROW_RE)) count += 1;
  return count;
}

export function extractMetalKernelNames(prompt: string): string[] {
  const names: string[] = [];
  KERNEL_DECL_RE.lastIndex = 0;
  for (const match of prompt.matchAll(KERNEL_DECL_RE)) {
    const name = match[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function augmentPromptDiversity(payload: Record<string, unknown>): void {
  const messages = payload.messages;
  if (!Array.isArray(messages) || messages.length === 0) return;
  const last = messages[messages.length - 1];
  if (!last || typeof last !== "object") return;
  const msg = last as Record<string, unknown>;
  if (typeof msg.content !== "string") return;

  const hyps = extractPriorHypotheses(msg.content);
  if (hyps.length === 0) return;

  const nRows = countPriorLedgerRows(msg.content);
  const kernels = extractMetalKernelNames(msg.content);
  const focusLine =
    kernels.length > 0
      ? `For this iteration (#${nRows + 1}), target a **different** kernel/mechanism; suggested focus: \`${kernels[nRows % kernels.length]}\`.`
      : `For this iteration (#${nRows + 1}), target a **different** kernel/mechanism.`;
  const bullets = hyps.slice(-15).map((h) => `- ${h}`).join("\n");
  msg.content =
    `${msg.content}\n\n## Diversity Requirement (DO NOT REPEAT)\n` +
    `Already attempted (reverted or tested — DO NOT repeat or paraphrase any of these):\n` +
    `${bullets}\n${focusLine}\n`;
}

export function applyThinkingAndSampling(
  payload: Record<string, unknown>,
  thinkingBudget: number,
  temperature: number,
): void {
  if (thinkingBudget <= 0) {
    if (payload.enable_thinking === undefined) payload.enable_thinking = false;
    const existing = payload.chat_template_kwargs;
    if (existing === undefined) {
      payload.chat_template_kwargs = { enable_thinking: false };
    } else if (existing && typeof existing === "object" && !Array.isArray(existing)) {
      const kwargs = existing as Record<string, unknown>;
      if (kwargs.enable_thinking === undefined) kwargs.enable_thinking = false;
    }
  } else if (payload.thinking_budget === undefined) {
    payload.thinking_budget = thinkingBudget;
  }

  if (temperature > 0) {
    payload.temperature = temperature;
    if (payload.top_p === undefined) payload.top_p = 0.9;
  }
}

export function nextForwardedPromptSeq(outDir: string): number {
  const dir = path.join(outDir, "prompts_sent");
  if (!existsSync(dir)) return 1;
  let max = 0;
  for (const name of readdirSync(dir)) {
    const m = name.match(/^req-(\d+)\.json$/);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max + 1;
}

export function saveForwardedPrompt(
  outDir: string,
  seq: number,
  payload: Record<string, unknown>,
  home: string,
): string {
  const dir = path.join(outDir, "prompts_sent");
  mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `req-${String(seq).padStart(4, "0")}.json`);
  const serialized = JSON.stringify(payload, null, 2);
  const sanitized = home ? serialized.split(home).join("~") : serialized;
  writeFileSync(filePath, `${sanitized}\n`, "utf8");
  return filePath;
}

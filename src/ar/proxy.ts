/**
 * Loopback-only Bun HTTP proxy for local proposer thinking/temperature control
 * and diversity prompt augmentation (zero Python, strict `127.0.0.1` bind).
 */
import os from "node:os";
import {
  applyThinkingAndSampling,
  augmentPromptDiversity,
  nextForwardedPromptSeq,
  saveForwardedPrompt,
  validateNonNegInt,
  validatePort,
  validateTemperature,
} from "./validators";

const MAX_PROXY_BODY_BYTES = 1024 * 1024;

export interface ProposerProxyOptions {
  listenPort: number;
  upstreamPort: number;
  thinkingBudget: number;
  temperature: number;
  outDir?: string;
  home?: string;
}

export interface ProposerProxyHandle {
  port: number;
  stop: () => void;
}

export function startProposerProxy(options: ProposerProxyOptions): ProposerProxyHandle {
  const listenPort =
    options.listenPort === 0 ? 0 : validatePort(String(options.listenPort));
  const upstreamPort = validatePort(String(options.upstreamPort));
  const thinkingBudget = validateNonNegInt(String(options.thinkingBudget), "thinking budget");
  const temperature = validateTemperature(String(options.temperature));
  if (listenPort !== 0 && listenPort === upstreamPort) {
    throw new Error("listenPort and upstreamPort must differ");
  }

  const upstream = `http://127.0.0.1:${upstreamPort}`;
  const outDir = options.outDir ?? "";
  const home = options.home ?? (process.env.HOME || os.homedir());
  let reqSeq = outDir ? nextForwardedPromptSeq(outDir) - 1 : 0;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: listenPort,
    idleTimeout: 255,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/health")) {
        try {
          const resp = await fetch(`${upstream}${url.pathname}`, {
            signal: AbortSignal.timeout(5000),
          });
          return new Response(await resp.arrayBuffer(), {
            status: resp.status,
            headers: {
              "Content-Type": resp.headers.get("Content-Type") ?? "application/json",
            },
          });
        } catch {
          return Response.json({ error: "upstream_not_ready" }, { status: 503 });
        }
      }

      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        const raw = await req.arrayBuffer();
        if (raw.byteLength > MAX_PROXY_BODY_BYTES) {
          return Response.json({ error: "payload_too_large" }, { status: 413 });
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(new TextDecoder().decode(raw));
        } catch {
          return Response.json({ error: "invalid_json" }, { status: 400 });
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return Response.json({ error: "expected_json_object" }, { status: 400 });
        }
        const payload = parsed as Record<string, unknown>;
        applyThinkingAndSampling(payload, thinkingBudget, temperature);
        augmentPromptDiversity(payload);
        if (outDir) {
          reqSeq += 1;
          try {
            saveForwardedPrompt(outDir, reqSeq, payload, home);
          } catch {
            // do not block forwarded request if optional audit log write fails
          }
        }
        try {
          const resp = await fetch(`${upstream}${url.pathname}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(600_000),
          });
          return new Response(await resp.arrayBuffer(), {
            status: resp.status,
            headers: {
              "Content-Type": resp.headers.get("Content-Type") ?? "application/json",
            },
          });
        } catch (err) {
          return Response.json({ error: (err as Error).message }, { status: 502 });
        }
      }

      return Response.json({ error: "not_found" }, { status: 404 });
    },
  });

  return {
    port: server.port ?? listenPort,
    stop: () => server.stop(true),
  };
}

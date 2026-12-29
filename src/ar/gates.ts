/**
 * Confirmation gate runner port and pure Bun `CargoGateRunner` for `capoeira`
 * (zero Python, serialized via `/tmp/capoeira-gpu.lock`).
 */
import {
  DEFAULT_GPU_LOCK,
  PACK_GATES,
  type GateOutcome,
  type GateRunnerPort,
  type GateSuiteResult,
} from "./types";
import { validateGateName } from "./validators";

export class CargoGateRunner implements GateRunnerPort {
  constructor(
    private readonly lockPath: string = DEFAULT_GPU_LOCK,
    private readonly envOverrides: Record<string, string> = {},
  ) {}

  async runGate(gate: string, cwd: string): Promise<GateOutcome> {
    const valid = validateGateName(gate);
    const proc = Bun.spawn(
      ["lockf", "-k", this.lockPath, "cargo", "test", "--release", "-p", "gpu", "--test", valid],
      {
        cwd,
        env: { ...process.env, LLMH_GATE_PARITY_ONLY: "1", ...this.envOverrides },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const detail = `${stdout}\n${stderr}`
      .trim()
      .split(/\r?\n/)
      .slice(-8)
      .join(" | ")
      .slice(0, 200);
    return { gate: valid, ok: code === 0, code, detail };
  }
}

/** Run every declared confirmation gate fail-closed and return exact pass/total counts. */
export async function runAllConfirmationGates(
  gates: readonly string[] = PACK_GATES,
  runner: GateRunnerPort,
  cwd: string,
): Promise<GateSuiteResult> {
  const results: GateOutcome[] = [];
  let passed = 0;
  for (const gate of gates) {
    const valid = validateGateName(gate);
    const outcome = await runner.runGate(valid, cwd);
    results.push(outcome);
    if (outcome.ok) passed += 1;
  }
  return { passed, total: gates.length, results };
}

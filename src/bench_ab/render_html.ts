/**
 * Pure HTML5 + inline SVG renderer for `Bench A-B` (`embedded_html`) PR Artifacts.
 *
 * Strictly zero `<script>` tags, zero external `src`/`href`, zero local home paths,
 * and strict HTML entity escaping on every interpolated value.
 */
import type { BenchABReport, PairedObservation } from "../ar/types";

export interface RenderMeta {
  title?: string;
  metricName?: string;
  unit?: string;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtPct(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "n/a";
  const sign = value > 0 ? "+" : "";
  return `${sign}${(value * 100).toFixed(2)}%`;
}

function decisionColor(decision: BenchABReport["decision"]): string {
  switch (decision) {
    case "keep":
      return "#1a7f37";
    case "discard":
      return "#cf222e";
    case "inconclusive":
      return "#9a6700";
  }
}

function renderSvgChart(
  report: BenchABReport,
  pairs: readonly PairedObservation[],
): string {
  if (pairs.length === 0) return "";
  const width = 680;
  const height = 220;
  const padL = 56;
  const padR = 20;
  const padT = 24;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxMag = Math.max(
    report.min_gain,
    report.aa_noise_bound,
    ...pairs.map((p) => Math.abs(p.gain)),
    0.02,
  ) * 1.15;

  const yOf = (val: number) => padT + ((maxMag - val) / (2 * maxMag)) * plotH;
  const yZero = yOf(0);
  const yNoisePos = yOf(report.aa_noise_bound);
  const yNoiseNeg = yOf(-report.aa_noise_bound);
  const yMinGain = yOf(report.min_gain);
  const step = plotW / pairs.length;
  const barW = Math.max(8, Math.min(44, step * 0.62));

  const bars = pairs
    .map((p, idx) => {
      const cx = padL + idx * step + step / 2;
      const x = cx - barW / 2;
      const yVal = yOf(p.gain);
      const yTop = Math.min(yVal, yZero);
      const barH = Math.max(1.5, Math.abs(yVal - yZero));
      const color = !p.driftOk ? "#8250df" : p.gain >= report.min_gain ? "#1a7f37" : p.gain >= 0 ? "#2da44e" : "#cf222e";
      return [
        `<rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${color}" />`,
        `<text x="${cx.toFixed(1)}" y="${(height - 12).toFixed(1)}" text-anchor="middle" font-size="11" fill="#57606a">P${p.pairIndex + 1} (${escapeHtml(p.order)})</text>`,
      ].join("");
    })
    .join("\n    ");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Paired gain chart">
    <rect x="${padL}" y="${yNoisePos.toFixed(1)}" width="${plotW}" height="${Math.max(1, yNoiseNeg - yNoisePos).toFixed(1)}" fill="#fff8c5" opacity="0.65" />
    <line x1="${padL}" y1="${yZero.toFixed(1)}" x2="${width - padR}" y2="${yZero.toFixed(1)}" stroke="#8c959f" stroke-width="1" />
    <line x1="${padL}" y1="${yMinGain.toFixed(1)}" x2="${width - padR}" y2="${yMinGain.toFixed(1)}" stroke="#1a7f37" stroke-width="1.5" stroke-dasharray="5,4" />
    <text x="${padL - 6}" y="${(yMinGain + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#1a7f37">${escapeHtml(fmtPct(report.min_gain))}</text>
    <text x="${padL - 6}" y="${(yZero + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#57606a">0%</text>
    <text x="${padL - 6}" y="${(yNoiseNeg + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#9a6700">${escapeHtml(fmtPct(-report.aa_noise_bound))}</text>
    ${bars}
  </svg>`;
}

/** Render a standalone, script-free HTML fragment/document for the `Bench A-B` PR Artifact. */
export function renderBenchABHtml(
  report: BenchABReport,
  pairs: readonly PairedObservation[] = [],
  meta: RenderMeta = {},
): string {
  const title = meta.title ?? `Bench A-B — ${report.mode.toUpperCase()} (${report.baseline_id} vs ${report.candidate_id})`;
  const metricLabel = meta.metricName ?? "metric";
  const unitSuffix = meta.unit ? ` ${escapeHtml(meta.unit)}` : "";
  const gatesText =
    report.gates_total !== undefined
      ? `${report.gates_passed} / ${report.gates_total}`
      : String(report.gates_passed);
  const underClass = report.judge_under_classification ?? 0;
  const badgeBg = decisionColor(report.decision);

  const rows = pairs
    .map(
      (p) =>
        `<tr><td>P${p.pairIndex + 1}</td><td>${escapeHtml(p.order)}</td><td>${p.baseline.toFixed(4)}${unitSuffix}</td><td>${p.candidate.toFixed(4)}${unitSuffix}</td><td>${escapeHtml(fmtPct(p.gain))}</td><td>${p.driftOk ? "ok" : "drift"}</td></tr>`,
    )
    .join("\n      ");

  const tableSection =
    pairs.length > 0
      ? `<h3>Paired Observations (${escapeHtml(metricLabel)})</h3>
    <table>
      <thead><tr><th>Pair</th><th>Order</th><th>Baseline</th><th>Candidate</th><th>Gain</th><th>Clock</th></tr></thead>
      <tbody>
      ${rows}
      </tbody>
    </table>`
      : "";

  const notesSection = report.notes
    ? `<p class="notes"><strong>Notes:</strong> ${escapeHtml(report.notes)}</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1f2328; margin: 16px; line-height: 1.45; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 12px; color: #fff; font-weight: 600; font-size: 12px; background: ${badgeBg}; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; margin: 14px 0; }
  .card { border: 1px solid #d0d7de; border-radius: 8px; padding: 10px 12px; background: #f6f8fa; }
  .label { font-size: 11px; color: #57606a; text-transform: uppercase; letter-spacing: 0.03em; }
  .value { font-size: 17px; font-weight: 600; margin-top: 2px; }
  table { border-collapse: collapse; width: 100%; margin-top: 8px; font-size: 13px; }
  th, td { border: 1px solid #d0d7de; padding: 6px 8px; text-align: left; }
  th { background: #f6f8fa; }
  .chart { border: 1px solid #d0d7de; border-radius: 8px; padding: 8px; margin: 12px 0; background: #fff; }
  .notes { font-size: 13px; color: #57606a; }
</style>
</head>
<body>
  <h2>${escapeHtml(title)} <span class="badge">${escapeHtml(report.decision.toUpperCase())}</span></h2>
  <p><code>${escapeHtml(report.schema_version)}</code> &middot; mode <code>${escapeHtml(report.mode)}</code> &middot; baseline <code>${escapeHtml(report.baseline_id)}</code> &middot; candidate <code>${escapeHtml(report.candidate_id)}</code> &middot; generated <code>${escapeHtml(report.generated_at)}</code></p>
  <div class="grid">
    <div class="card"><div class="label">Measured Gain</div><div class="value">${escapeHtml(fmtPct(report.measured_gain))}</div></div>
    <div class="card"><div class="label">Min Gain</div><div class="value">${escapeHtml(fmtPct(report.min_gain))}</div></div>
    <div class="card"><div class="label">A/A Noise Bound</div><div class="value">&plusmn;${escapeHtml(fmtPct(report.aa_noise_bound).replace("+", ""))}</div></div>
    <div class="card"><div class="label">Gates Passed</div><div class="value">${escapeHtml(gatesText)}</div></div>
    <div class="card"><div class="label">Under-Class.</div><div class="value">${underClass}</div></div>
  </div>
  ${pairs.length > 0 ? `<div class="chart">${renderSvgChart(report, pairs)}</div>` : ""}
  ${tableSection}
  ${notesSection}
</body>
</html>
`;
}

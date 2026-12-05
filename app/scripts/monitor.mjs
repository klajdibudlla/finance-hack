#!/usr/bin/env node
/**
 * Tenor thesis-health monitor worker (runs as its own process, e.g. in the Coder workspace).
 * Polls the app every MONITOR_INTERVAL_MS, logs thesis health, pillar status, new alerts and pending PM gates,
 * and flags provider degradation from /api/health. Read-only by default so it never moves a live demo.
 * Set MONITOR_AUTOPLAY=1 to also advance the market replay when monitoring is live and no gate is open.
 */
const BASE = process.env.TENOR_URL ?? "http://localhost:3001";
const EVERY = Number(process.env.MONITOR_INTERVAL_MS ?? 15000);
const AUTOPLAY = process.env.MONITOR_AUTOPLAY === "1";
const seen = new Set();
let lastLine = "";
const ts = () => new Date().toISOString();

async function tick() {
  try {
    const [h, s] = await Promise.all([
      fetch(`${BASE}/api/health`).then((r) => r.json()),
      fetch(`${BASE}/api/session`).then((r) => r.json()),
    ]);
    const degraded = Object.entries(h.providers ?? {}).filter(([, v]) => /^mock|^in-memory|failed/.test(String(v))).map(([k]) => k);
    for (const a of s.alerts ?? []) {
      if (seen.has(a.alertId)) continue;
      seen.add(a.alertId);
      console.log(`${ts()} ALERT ${a.severity} day ${a.day}: ${a.message} (health ${Math.round(a.healthScore)}, P&L ${Math.round(a.pnlUsd)})`);
    }
    const pillars = s.monitor ? Object.entries(s.monitor.pillars).map(([k, v]) => `${k}=${v}`).join(" ") : "-";
    const line = `trade=${s.trade?.tradeId ?? "-"} status=${s.trade?.status ?? "-"} day=${s.day} health=${s.monitor ? Math.round(s.monitor.health) : "-"} pillars[${pillars}] gate=${s.pending?.kind ?? "-"}${degraded.length ? ` degraded=${degraded.join(",")}` : ""}`;
    if (line !== lastLine) { console.log(`${ts()} ${line}`); lastLine = line; }
    if (AUTOPLAY && s.plan && !s.pending && s.trade?.status !== "TERMINATED" && s.day < s.totalDays - 1) {
      const r = await fetch(`${BASE}/api/replay?ms=200`); await r.text();
    }
  } catch (e) {
    console.log(`${ts()} app unreachable: ${e.message}`);
  }
}
console.log(`${ts()} Tenor monitor watching ${BASE} every ${EVERY}ms${AUTOPLAY ? " (autoplay)" : ""}`);
await tick();
setInterval(tick, EVERY);

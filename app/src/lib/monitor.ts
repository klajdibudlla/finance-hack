import type { ParCurve } from "./curve";
import { round } from "./curve";
import { packageDv01, packagePv } from "./risk";
import { aggregateSentiment, freshState, healthScore, pillarStatus, stepIndicator, type IndicatorState } from "./rules";
import { Alert, type MonitoringPlan, type PillarStatus } from "./schemas";
import type { Tick, Headline } from "../fixtures/scenarioA";

export type PricedLeg = { tenorYears: number; notional: number; payReceive: "PAY_FIXED" | "RECEIVE_FIXED"; fixedRate: number };

export function curveFromTick(t: Tick): ParCurve {
  const s2 = t.values.SOFR_2Y!, s10 = t.values.SOFR_10Y!;
  return { 1: s2, 2: s2, 10: s10, 30: s10 };
}

export interface MonitorState {
  indicators: Record<string, IndicatorState>;
  pillars: Record<string, PillarStatus>;
  health: number;
  entrySpreadBp: number;
  stopHit: boolean;
  healthBelow50: boolean;
}

export function initMonitor(plan: MonitoringPlan, entrySpreadBp: number): MonitorState {
  const indicators: Record<string, IndicatorState> = {};
  const pillars: Record<string, PillarStatus> = {};
  for (const p of plan.pillars) { pillars[p.pillarId] = "INTACT"; for (const i of p.indicators) indicators[i.indicatorId] = freshState(); }
  return { indicators, pillars, health: 100, entrySpreadBp, stopHit: false, healthBelow50: false };
}

/** Sentiment scorer interface: mock reads the fixture's mockScore; real one calls the LLM (callStructured) per item. */
export type SentimentScorer = (h: Headline, pillarStatement: string) => Promise<{ score: number; reason: string }>;
export const mockScorer: SentimentScorer = async (h) => ({ score: h.mockScore, reason: "simulated score from fixture" });

/** One deterministic monitoring tick. Returns the new state, observations, and any alerts (all Zod-validated). */
export async function monitorTick(args: {
  tradeId: string;
  plan: MonitoringPlan;
  state: MonitorState;
  tick: Tick;
  legs: PricedLeg[];
  headlines: Headline[]; // candidate headlines (already matched to pillars via vector search)
  scorer: SentimentScorer;
}) {
  const { plan, tick, tradeId } = args;
  const st: MonitorState = structuredClone(args.state);
  const observations: Record<string, unknown>[] = [];
  const alerts: Alert[] = [];
  const curve = curveFromTick(tick);
  const pnl = packagePv(curve, args.legs);
  const dv01 = packageDv01(curve, args.legs);
  const prevPillars = { ...st.pillars };
  const evidenceByPillar: Record<string, Alert["evidence"]> = {};

  for (const p of plan.pillars) {
    const ev: Alert["evidence"] = [];
    for (const ind of p.indicators) {
      let value: number | null = null;
      if (ind.kind === "sentiment") {
        const recent = args.headlines.filter((h) => h.day <= tick.day && tick.day - h.day <= 5);
        const scored = await Promise.all(recent.map(async (h) => ({ h, ...(await args.scorer(h, p.statement)) })));
        value = aggregateSentiment(scored.map((s) => ({ score: s.score, ageDays: tick.day - s.h.day })), ind.rule.type === "sentiment" ? ind.rule.halfLifeDays : 3);
        for (const s of scored.filter((x) => x.score < 0 && x.h.day === tick.day))
          ev.push({ kind: "headline", text: `${s.h.text} (${s.reason})`, url: s.h.url, source: s.h.source, value: s.score });
      } else {
        value = tick.values[ind.catalogKey!] ?? null;
      }
      const before = st.indicators[ind.indicatorId];
      const after = stepIndicator(ind.rule, before, value);
      st.indicators[ind.indicatorId] = after;
      if (value !== null) observations.push({ tradeId, indicatorId: ind.indicatorId, day: tick.day, date: tick.date, value });
      if (after.consecutiveBreaches > 0 && value !== null && ind.rule.type !== "sentiment")
        ev.push({ kind: "value", text: `${ind.catalogKey} = ${value} vs threshold ${ind.rule.op} ${ind.rule.value}`, value, threshold: ind.rule.value });
      if (ind.rule.type === "sentiment" && after.consecutiveBreaches > 0 && value !== null)
        ev.push({ kind: "value", text: `sentiment "${ind.query}" = ${value} vs break below ${ind.rule.breakBelow}`, value, threshold: ind.rule.breakBelow });
    }
    st.pillars[p.pillarId] = pillarStatus(p.indicators.map((i) => st.indicators[i.indicatorId]));
    evidenceByPillar[p.pillarId] = ev;
  }
  st.health = healthScore(plan.pillars.map((p) => ({ weight: p.weight, status: st.pillars[p.pillarId] })));
  const severity = (base: "INFO" | "WARN"): Alert["severity"] => (st.health < 40 ? "CRITICAL" : base);
  const suggested = (): Alert["suggestedAction"] => (st.health < 40 ? "UNWIND" : st.health < 70 ? "REDUCE" : "HOLD");
  const mk = (pillarId: string | null, trigger: Alert["trigger"], base: "INFO" | "WARN", message: string, evidence: Alert["evidence"]) =>
    Alert.parse({
      alertId: `A-${tradeId}-${tick.day}-${pillarId ?? trigger}`, tradeId, day: tick.day, date: tick.date, pillarId, severity: severity(base), trigger, message, evidence,
      pnlUsd: pnl, dv01, healthScore: st.health, suggestedAction: suggested(), suggestionIsSuggestion: true,
    });

  for (const p of plan.pillars) {
    const [a, b] = [prevPillars[p.pillarId], st.pillars[p.pillarId]];
    if (a !== b && b !== "INTACT")
      alerts.push(mk(p.pillarId, "PILLAR_STATUS_CHANGE", b === "BROKEN" ? "WARN" : "INFO", `Pillar "${p.statement}" ${a} -> ${b}`, evidenceByPillar[p.pillarId]));
  }
  const spreadMove = round((tick.values.SOFR_2S10S ?? st.entrySpreadBp) - st.entrySpreadBp, 2);
  if (!st.stopHit && (spreadMove <= plan.limits.stopLossBp || pnl <= plan.limits.stopLossUsd)) {
    st.stopHit = true;
    alerts.push(mk(null, "RISK_LIMIT", "WARN", `Stop-loss hit: spread ${spreadMove}bp vs stop ${plan.limits.stopLossBp}bp, P&L ${pnl}`, [
      { kind: "value", text: `2s10s move ${spreadMove}bp`, value: spreadMove, threshold: plan.limits.stopLossBp },
    ]));
  }
  if (!st.healthBelow50 && st.health < 50) {
    st.healthBelow50 = true;
    alerts.push(mk(null, "HEALTH_BELOW_50", "WARN", `Thesis health fell to ${st.health}`, []));
  }
  return { state: st, observations, alerts, pnl, dv01 };
}

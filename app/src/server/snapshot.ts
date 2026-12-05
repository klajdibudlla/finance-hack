import type { Session } from "./session";
import { SCENARIO_A } from "../fixtures/scenarioA";

/** UI-facing state. Technical details (providers, models) are deliberately NOT here; they live in /api/health and the audit drawer. */
export async function snapshot(s: Session) {
  const o = s.orch;
  const series = s.ticks.slice(0, s.day + 1).map((t) => ({ day: t.day, spread: t.values.SOFR_2S10S ?? null }));
  return {
    day: s.day, totalDays: s.ticks.length, pending: o.pending, trade: o.trade, plan: o.plan, monitor: o.monitor, alerts: o.alerts,
    postMortem: o.postMortem, lessons: s.memory.lessons, trust: s.memory.trust, cards: s.memory.cards, trace: s.agent.trace, busy: s.agent.busy,
    series, entrySpread: o.monitor?.entrySpreadBp ?? null, stopBp: o.plan?.limits.stopLossBp ?? null,
    audit: await s.repo.auditFor(null), shockDay: SCENARIO_A.shockDay,
  };
}

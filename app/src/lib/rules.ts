import type { Indicator, Pillar, PillarStatus, Rule } from "./schemas";

/** Deterministic rule evaluation. The LLM picks thresholds at plan time; it never decides a breach. */

export function compare(op: "<" | "<=" | ">" | ">=", x: number, v: number): boolean {
  switch (op) {
    case "<": return x < v;
    case "<=": return x <= v;
    case ">": return x > v;
    case ">=": return x >= v;
  }
}

export interface IndicatorState {
  consecutiveBreaches: number;
  broken: boolean;
  lastValue: number | null;
}
export const freshState = (): IndicatorState => ({ consecutiveBreaches: 0, broken: false, lastValue: null });

/**
 * One tick for one indicator. `value` is null when there is no new observation (e.g. no auction today).
 * threshold: hysteresis, breaks after N consecutive breaches. event: breaks immediately. sentiment: value is the
 * recency-decayed aggregate score, breaks after 2 consecutive readings below breakBelow.
 * Once broken an indicator stays broken (sticky) for the life of the trade.
 */
export function stepIndicator(rule: Rule, prev: IndicatorState, value: number | null): IndicatorState {
  if (value === null) return prev;
  if (prev.broken) return { ...prev, lastValue: value };
  let breached: boolean;
  let needed: number;
  if (rule.type === "threshold") { breached = compare(rule.op, value, rule.value); needed = rule.consecutive; }
  else if (rule.type === "event") { breached = compare(rule.op, value, rule.value); needed = 1; }
  else { breached = value < rule.breakBelow; needed = 2; }
  const consecutiveBreaches = breached ? prev.consecutiveBreaches + 1 : 0;
  return { consecutiveBreaches, broken: consecutiveBreaches >= needed, lastValue: value };
}

/** BROKEN if any indicator is broken; WEAKENING if any indicator is mid-breach; else INTACT. */
export function pillarStatus(states: IndicatorState[]): PillarStatus {
  if (states.some((s) => s.broken)) return "BROKEN";
  if (states.some((s) => s.consecutiveBreaches > 0)) return "WEAKENING";
  return "INTACT";
}

const STATUS_SCORE: Record<PillarStatus, number> = { INTACT: 100, WEAKENING: 50, BROKEN: 0 };

/** Thesis health 0..100 = weighted pillar score. */
export function healthScore(pillars: { weight: number; status: PillarStatus }[]): number {
  const w = pillars.reduce((s, p) => s + p.weight, 0);
  return Math.round(pillars.reduce((s, p) => s + p.weight * STATUS_SCORE[p.status], 0) / w);
}

/** Recency-decayed sentiment aggregate in [-1, 1]. items: {score in [-1,1], ageDays >= 0}. */
export function aggregateSentiment(items: { score: number; ageDays: number }[], halfLifeDays: number): number | null {
  if (!items.length) return null;
  let num = 0, den = 0;
  for (const it of items) {
    const w = Math.pow(0.5, it.ageDays / halfLifeDays);
    num += w * it.score;
    den += w;
  }
  return Math.round((num / den) * 1000) / 1000;
}

export type { Indicator, Pillar };

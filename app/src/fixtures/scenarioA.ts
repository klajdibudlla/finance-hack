/**
 * Scenario A replay fixture: 2s10s SOFR steepener, "term premium rebuild". 60 USNY trading days, deterministic (seeded).
 * Planted break on day 35: strong 10y auction (stop-through) + flight-to-quality rally flattens the curve, and
 * contradicting fiscal headlines cluster around it. Before day 30 the series is noise only (no alert expected).
 */
import { isBusinessDay, addDays } from "../lib/calendar";
import type { CatalogKey } from "../lib/catalog";

export const SCENARIO_A = {
  id: "A",
  pmPrompt:
    "Put on a 2s10s steepener, 100k DV01, cleared at LCH. Thesis: term premium rebuilds as Treasury supply stays heavy and the Fed cuts the front end.",
  tradeDate: "2026-12-07",
  replayStart: "2026-12-09",
  shockDay: 35,
  expectedBreakByDay: 37, // detected within 2 simulated days
  noAlertBeforeDay: 30,
} as const;

/** Scenario B: same idea, but traded on 2026-12-23 so naive T+2 lands on Christmas (USNY holiday) -> agent rolls it. */
export const SCENARIO_B = { ...SCENARIO_A, id: "B", tradeDate: "2026-12-23" } as const;

function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());

export interface Tick {
  day: number;
  date: string;
  values: Partial<Record<CatalogKey, number>>; // only series observed that day
}

export interface Headline { newsId: string; day: number; date: string; source: string; url: string; text: string; mockScore: number }

export function tradingDays(start: string, n: number): string[] {
  const out: string[] = [];
  let d = start;
  while (out.length < n) { if (isBusinessDay(d, "USNY")) out.push(d); d = addDays(d, 1); }
  return out;
}

export function generateScenarioA(seed = 7): { ticks: Tick[]; headlines: Headline[] } {
  const r = mulberry32(seed);
  const dates = tradingDays(SCENARIO_A.replayStart, 60);
  let s2 = 3.55, ar = 0, ff = -45;
  const ticks: Tick[] = [];
  let shock = 0;
  for (let day = 0; day < 60; day++) {
    s2 += (gauss(r) * 2) / 100; // 2bp/day
    ar = 0.6 * ar + gauss(r) * 0.9;
    if (day === 35) shock -= 14;
    if (day === 36) shock -= 6;
    const spreadBp = 40 + 0.15 * day + ar + shock;
    ff += gauss(r) * 0.8;
    const values: Tick["values"] = {
      SOFR_2Y: +s2.toFixed(4),
      SOFR_10Y: +(s2 + spreadBp / 100).toFixed(4),
      SOFR_2S10S: +spreadBp.toFixed(2),
      UST2Y_MINUS_FF: +ff.toFixed(2),
    };
    if (day === 10) values.UST_10Y_AUCTION_TAIL = 1.2;
    if (day === 22) values.UST_10Y_AUCTION_TAIL = 0.8;
    if (day === 35) values.UST_10Y_AUCTION_TAIL = -2.5; // strong stop-through
    ticks.push({ day, date: dates[day], values });
  }
  const h = (day: number, source: string, text: string, mockScore: number): Headline => ({
    newsId: `A-${day}-${source}`, day, date: dates[day], source, url: `https://example.com/simulated/${day}/${source.toLowerCase()}`, text, mockScore,
  });
  const headlines: Headline[] = [
    h(2, "Reuters", "Treasury signals refunding sizes to stay elevated as deficits widen", 0.6),
    h(6, "Bloomberg", "Fiscal worries resurface as Treasury supply outlook heavy, term premium climbs", 0.5),
    h(10, "WSJ", "10-year Treasury auction tails as demand softens for long-dated supply", 0.6),
    h(14, "FT", "Fed officials open door to further front-end cuts in 2027", 0.3),
    h(18, "Reuters", "Bond market quiet ahead of holidays; curve little changed", 0.0),
    h(22, "Bloomberg", "Another soft 10-year auction keeps long-end term premium elevated", 0.5),
    h(27, "CNBC", "Strategists split on whether term premium rebuild has further to run", 0.0),
    h(34, "Reuters", "Risk-off: equities slide, haven demand for Treasuries surges", -0.6),
    h(35, "Bloomberg", "Blowout 10-year auction stops through by 2.5bp as foreign demand floods in", -0.9),
    h(35, "WSJ", "Flight to quality flattens curve; fiscal worries fade as haven bid dominates Treasury supply concerns", -0.8),
    h(36, "FT", "Investors pile into long bonds, term premium collapses", -0.8),
    h(37, "Reuters", "Treasury supply worries recede after strong auction week", -0.7),
  ];
  return { ticks, headlines };
}

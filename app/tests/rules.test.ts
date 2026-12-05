import { describe, expect, it } from "vitest";
import { aggregateSentiment, freshState, healthScore, pillarStatus, stepIndicator } from "../src/lib/rules";

describe("rule evaluation", () => {
  const thr = { type: "threshold", op: "<", value: 32, consecutive: 2 } as const;
  it("hysteresis: one noisy print does not break, two consecutive do", () => {
    let s = stepIndicator(thr, freshState(), 31);
    expect(s.broken).toBe(false);
    expect(pillarStatus([s])).toBe("WEAKENING");
    s = stepIndicator(thr, s, 33);
    expect(s.consecutiveBreaches).toBe(0);
    s = stepIndicator(thr, stepIndicator(thr, s, 31), 30);
    expect(s.broken).toBe(true);
    expect(pillarStatus([s])).toBe("BROKEN");
  });
  it("event rules fire immediately; null = no observation", () => {
    const ev = { type: "event", op: "<", value: -1 } as const;
    expect(stepIndicator(ev, freshState(), null)).toEqual(freshState());
    expect(stepIndicator(ev, freshState(), -2.5).broken).toBe(true);
  });
  it("broken is sticky", () => {
    const s = stepIndicator(thr, { consecutiveBreaches: 2, broken: true, lastValue: 30 }, 50);
    expect(s.broken).toBe(true);
  });
  it("health is the weighted pillar score", () => {
    expect(healthScore([{ weight: 0.4, status: "BROKEN" }, { weight: 0.3, status: "INTACT" }, { weight: 0.3, status: "BROKEN" }])).toBe(30);
    expect(healthScore([{ weight: 0.5, status: "WEAKENING" }, { weight: 0.5, status: "INTACT" }])).toBe(75);
  });
  it("sentiment aggregates with recency decay", () => {
    expect(aggregateSentiment([], 3)).toBeNull();
    const v = aggregateSentiment([{ score: -1, ageDays: 0 }, { score: 1, ageDays: 6 }], 3)!;
    expect(v).toBeCloseTo((-1 + 0.25) / 1.25, 3);
  });
});

import { describe, expect, it } from "vitest";
import { annuity, bootstrapDfs, spread2s10s } from "../src/lib/curve";
import { legDv01, legPv, notionalForDv01, packageDv01, packagePv, steepenerLegs } from "../src/lib/risk";

const flat = { 1: 4, 2: 4, 10: 4, 30: 4 };
const curve = { 1: 3.6, 2: 3.55, 10: 3.95, 30: 4.1 };

describe("curve", () => {
  it("bootstraps flat 4% annual par curve to 1/1.04^n", () => {
    const dfs = bootstrapDfs(flat, 5);
    dfs.forEach((df, i) => expect(df).toBeCloseTo(1 / 1.04 ** (i + 1), 10));
  });
  it("2s10s spread in bp", () => expect(spread2s10s(curve)).toBeCloseTo(40, 6));
});

describe("DV01", () => {
  it("payer DV01 positive, receiver negative, size = notional * annuity * 1bp", () => {
    const n = 100_000_000;
    const exp = n * annuity(flat, 10) * 1e-4;
    expect(legDv01(flat, { tenorYears: 10, notional: n, payReceive: "PAY_FIXED" })).toBeCloseTo(exp, 1);
    expect(legDv01(flat, { tenorYears: 10, notional: n, payReceive: "RECEIVE_FIXED" })).toBeCloseTo(-exp, 1);
    expect(exp).toBeGreaterThan(80_000); // ~8.1 years of annuity at 4%
    expect(exp).toBeLessThan(82_000);
  });
  it("DV01-neutral steepener: each leg ~100k DV01, package DV01 ~ 0, round lots", () => {
    const { short, long } = steepenerLegs(curve, 2, 10, 100_000);
    expect(short.notional % 1_000_000).toBe(0);
    expect(long.notional % 1_000_000).toBe(0);
    expect(short.notional).toBeGreaterThan(long.notional); // 2y needs ~4x the notional of 10y
    expect(Math.abs(legDv01(curve, short) + 100_000)).toBeLessThan(500);
    expect(Math.abs(legDv01(curve, long) - 100_000)).toBeLessThan(500);
    expect(Math.abs(packageDv01(curve, [short, long]))).toBeLessThan(1_000);
  });
  it("notionalForDv01 inverts DV01", () => {
    const n = notionalForDv01(flat, 5, 50_000);
    expect(legDv01(flat, { tenorYears: 5, notional: n, payReceive: "PAY_FIXED" })).toBeCloseTo(50_000, -3);
  });
});

describe("P&L", () => {
  it("at-market swap has zero PV; steepener gains ~DV01 per bp of steepening", () => {
    const { short, long } = steepenerLegs(curve, 2, 10, 100_000);
    const legs = [{ ...short, fixedRate: 3.55 }, { ...long, fixedRate: 3.95 }];
    expect(packagePv(curve, legs)).toBeCloseTo(0, 0);
    const steeper = { ...curve, 10: 4.05 }; // +10bp on 10y
    const pnl = packagePv(steeper, legs);
    expect(pnl).toBeGreaterThan(900_000);
    expect(pnl).toBeLessThan(1_100_000);
    expect(legPv(steeper, legs[1])).toBeGreaterThan(0);
  });
});

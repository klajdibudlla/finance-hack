import { describe, expect, it } from "vitest";
import { autoFix, MockOms, validatePackage } from "../src/lib/booking";
import { naiveSpot, rollFollowing } from "../src/lib/calendar";
import type { Ticket } from "../src/lib/schemas";

const leg = (over: Partial<Ticket["legs"][number]> = {}): Ticket["legs"][number] => ({
  legId: "L1", product: "IRS_SOFR", payReceive: "PAY_FIXED", tenorYears: 10, notional: 120_000_000, fixedRate: 3.95, index: "SOFR",
  effective: "2026-12-09", maturity: "2036-12-09", dayCount: "ACT/360", payFreq: "1Y", bdc: "MODFOLLOWING", calendar: "USNY", resetLagDays: 2, dv01: 100_000, ...over,
});
const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  ticketId: "TK", template: "CURVE_TRADE", direction: "STEEPENER", targetDv01: 100_000, dv01Neutral: true, tradeDate: "2026-12-07",
  counterparty: null, clearingVenue: "LCH", csa: null, thesisText: "x", defaultsApplied: [],
  legs: [leg({ legId: "L1", payReceive: "RECEIVE_FIXED", tenorYears: 2, notional: 520_000_000, dv01: -100_100 }), leg({ legId: "L2" })], ...over,
});

describe("mock booking validation", () => {
  it("accepts a clean cleared package", () => expect(validatePackage(ticket())).toEqual({ ok: true }));
  it("bilateral needs counterparty and CSA", () => {
    const r = validatePackage(ticket({ clearingVenue: "BILATERAL" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.code)).toEqual(["MISSING_COUNTERPARTY", "MISSING_CSA"]);
  });
  it("flags calendar mismatch, non-round lot, holiday effective, non-neutral DV01", () => {
    const t = ticket({ legs: [leg({ legId: "L1", calendar: "GBLO", notional: 520_400_000, effective: "2026-12-25", dv01: -80_000 }), leg({ legId: "L2" })] });
    const r = validatePackage(t);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(new Set(r.errors.map((e) => e.code))).toEqual(new Set(["CALENDAR_MISMATCH", "NOT_ROUND_LOT", "EFFECTIVE_ON_HOLIDAY", "DV01_NOT_NEUTRAL"]));
  });
  it("Scenario B: naive T+2 from 2026-12-23 lands on Christmas; autoFix rolls to 2026-12-28", () => {
    const eff = naiveSpot("2026-12-23");
    expect(eff).toBe("2026-12-25");
    expect(rollFollowing(eff, "USNY")).toBe("2026-12-28");
    const t = ticket({ legs: ticket().legs.map((l) => ({ ...l, effective: eff })) });
    const r = validatePackage(t);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const fixed = autoFix(t, r.errors);
    expect(fixed.unresolved).toEqual([]);
    expect(fixed.ticket.legs.every((l) => l.effective === "2026-12-28")).toBe(true);
    expect(validatePackage(fixed.ticket)).toEqual({ ok: true });
  });
  it("idempotency key prevents double booking; lifecycle enforced", () => {
    const oms = new MockOms(() => "t");
    const a = oms.book(ticket(), "k1"), b = oms.book(ticket(), "k1");
    expect(a.ok && b.ok && a.trade.tradeId === b.trade.tradeId).toBe(true);
    if (!a.ok) return;
    expect(oms.affirm(a.trade.tradeId).status).toBe("AFFIRMED");
    expect(oms.terminate(a.trade.tradeId, "OFFSET").status).toBe("TERMINATED");
    expect(() => oms.terminate(a.trade.tradeId, "OFFSET")).toThrow();
  });
});

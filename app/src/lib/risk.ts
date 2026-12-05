import { annuity, interpPar, round, type ParCurve } from "./curve";
import type { Leg } from "./schemas";

export const ROUND_LOT = 1_000_000;

/** DV01 (USD per 1bp) of a vanilla SOFR swap leg. Sign convention: PAY_FIXED gains when rates rise => +DV01. */
export function legDv01(curve: ParCurve, leg: Pick<Leg, "tenorYears" | "notional" | "payReceive">): number {
  const mag = leg.notional * annuity(curve, leg.tenorYears) * 1e-4;
  return round(leg.payReceive === "PAY_FIXED" ? mag : -mag, 2);
}

export function packageDv01(curve: ParCurve, legs: Pick<Leg, "tenorYears" | "notional" | "payReceive">[]): number {
  return round(legs.reduce((s, l) => s + legDv01(curve, l), 0), 2);
}

/** Notional that carries `dv01` USD/bp at `tenorYears`, rounded to the booking system's round lot. */
export function notionalForDv01(curve: ParCurve, tenorYears: number, dv01: number, lot = ROUND_LOT): number {
  const raw = dv01 / (annuity(curve, tenorYears) * 1e-4);
  return Math.round(raw / lot) * lot;
}

/**
 * DV01-neutral steepener: receive fixed on the short tenor, pay fixed on the long tenor, each leg ~targetDv01.
 * Package DV01 ~ 0, so P&L is driven by the spread only.
 */
export function steepenerLegs(curve: ParCurve, shortT: number, longT: number, targetDv01: number) {
  return {
    short: { tenorYears: shortT, payReceive: "RECEIVE_FIXED" as const, notional: notionalForDv01(curve, shortT, targetDv01) },
    long: { tenorYears: longT, payReceive: "PAY_FIXED" as const, notional: notionalForDv01(curve, longT, targetDv01) },
  };
}

/**
 * Mark-to-market P&L of a swap leg struck at `fixedRate` (%), revalued on `curve`:
 * PV(payer) = (par_now - fixed) * annuity * notional. Remaining tenor held constant (no roll-down) for the demo window.
 */
export function legPv(curve: ParCurve, leg: Pick<Leg, "tenorYears" | "notional" | "payReceive"> & { fixedRate: number }): number {
  const par = interpPar(curve, leg.tenorYears);
  const pv = ((par - leg.fixedRate) / 100) * annuity(curve, leg.tenorYears) * leg.notional;
  return round(leg.payReceive === "PAY_FIXED" ? pv : -pv, 2);
}

export function packagePv(curve: ParCurve, legs: (Pick<Leg, "tenorYears" | "notional" | "payReceive"> & { fixedRate: number })[]): number {
  return round(legs.reduce((s, l) => s + legPv(curve, l), 0), 2);
}

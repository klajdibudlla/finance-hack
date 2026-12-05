/**
 * Deterministic SOFR curve: bootstrap annual-pay discount factors from par swap rates,
 * linear interpolation of par rates between pillar tenors. Hand-rolled on purpose (spec: no QuantLib needed).
 */
export type ParCurve = Record<number, number>; // tenorYears -> par rate in % (e.g. 4.05)

export function interpPar(curve: ParCurve, t: number): number {
  const ts = Object.keys(curve).map(Number).sort((a, b) => a - b);
  if (t <= ts[0]) return curve[ts[0]];
  if (t >= ts[ts.length - 1]) return curve[ts[ts.length - 1]];
  for (let i = 0; i < ts.length - 1; i++) {
    const [a, b] = [ts[i], ts[i + 1]];
    if (t >= a && t <= b) return curve[a] + ((curve[b] - curve[a]) * (t - a)) / (b - a);
  }
  throw new Error("unreachable");
}

/** Discount factors for years 1..maxT from annual par rates: DF_n = (1 - S_n * sum_{i<n} DF_i) / (1 + S_n). */
export function bootstrapDfs(curve: ParCurve, maxT: number): number[] {
  const dfs: number[] = [];
  let annuity = 0;
  for (let n = 1; n <= maxT; n++) {
    const s = interpPar(curve, n) / 100;
    const df = (1 - s * annuity) / (1 + s);
    dfs.push(df);
    annuity += df;
  }
  return dfs;
}

/** Annuity (PV01 per unit notional per 100% rate) of an annual fixed leg for integer tenor. */
export function annuity(curve: ParCurve, tenorYears: number): number {
  return bootstrapDfs(curve, tenorYears).reduce((s, x) => s + x, 0);
}

/** 2s10s spread in bp. */
export function spread2s10s(curve: ParCurve): number {
  return round((interpPar(curve, 10) - interpPar(curve, 2)) * 100, 4);
}

export const round = (x: number, dp = 2) => Math.round(x * 10 ** dp) / 10 ** dp;

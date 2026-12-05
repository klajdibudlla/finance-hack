/**
 * Deterministic jobs (pricing, DV01, rule eval) behind one interface, run in-process.
 */
import { packageDv01, packagePv, steepenerLegs } from "./risk";
import { stepIndicator } from "./rules";
import type { ParCurve } from "./curve";

export type JobName = "price" | "dv01" | "steepener_legs" | "rule_step";
export interface ComputeRunner {
  readonly kind: "local";
  run<T = unknown>(job: JobName, payload: unknown): Promise<T>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function runJobLocally(job: JobName, p: any): unknown {
  switch (job) {
    case "price": return packagePv(p.curve as ParCurve, p.legs);
    case "dv01": return packageDv01(p.curve as ParCurve, p.legs);
    case "steepener_legs": return steepenerLegs(p.curve, p.shortT, p.longT, p.targetDv01);
    case "rule_step": return stepIndicator(p.rule, p.prev, p.value);
  }
}

export class LocalCompute implements ComputeRunner {
  readonly kind = "local" as const;
  async run<T>(job: JobName, payload: unknown) {
    return runJobLocally(job, payload) as T;
  }
}

export function computeFromEnv(): ComputeRunner {
  return new LocalCompute();
}

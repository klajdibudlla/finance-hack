/**
 * Deterministic jobs (pricing, DV01, rule eval) behind one interface. Local = in-process. Archil = the same job
 * bundle run via disk.exec in a microVM next to the data (npm package "disk"). Archil path is unverified scaffolding.
 */
import { packageDv01, packagePv, steepenerLegs } from "./risk";
import { stepIndicator } from "./rules";
import type { ParCurve } from "./curve";

export type JobName = "price" | "dv01" | "steepener_legs" | "rule_step";
export interface ComputeRunner {
  readonly kind: "local" | "archil";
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

export class ArchilCompute implements ComputeRunner {
  readonly kind = "archil" as const;
  constructor(private diskId: string) {}
  async run<T>(job: JobName, payload: unknown): Promise<T> {
    const mod = "disk"; // optional dependency; install with `npm i disk` when ARCHIL keys exist
    const archil: any = await import(/* webpackIgnore: true */ mod);
    const disk = await archil.getDisk(this.diskId);
    const key = `jobs/in/${job}-${Date.now()}.json`;
    await disk.putObject(key, JSON.stringify(payload));
    // jobs/runner.mjs = bundled copy of runJobLocally (built by `npm run build:jobs`, TODO) uploaded to the disk
    const res = await disk.exec(`node jobs/runner.mjs ${job} ${key}`, { baseImage: "node:22", network: { egress: { default: "deny", allow: [] } } });
    if (res.exitCode !== 0) throw new Error(`archil job ${job} failed: ${res.stderr}`);
    return JSON.parse(res.stdout) as T;
  }
}

export function computeFromEnv(env = process.env): ComputeRunner {
  return env.COMPUTE_PROVIDER === "archil" && env.ARCHIL_API_KEY && env.ARCHIL_DISK_ID ? new ArchilCompute(env.ARCHIL_DISK_ID) : new LocalCompute();
}

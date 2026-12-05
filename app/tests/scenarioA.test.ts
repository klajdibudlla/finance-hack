import { describe, expect, it } from "vitest";
import { SCENARIO_A, SCENARIO_B } from "../src/fixtures/scenarioA";
import { assertNumbersSourced } from "../src/lib/orchestrator";
import { setup } from "./helpers";

async function runToBreak(tradeDate: string) {
  const s = setup();
  const r = await s.orch.intake(SCENARIO_A.pmPrompt, tradeDate);
  if (r.kind !== "gate") throw new Error("expected ticket gate");
  const booked = await s.orch.confirmTicket(r.gate.gateId);
  if (!("gate" in booked) || !booked.gate) throw new Error("booking needed PM");
  await s.orch.approvePlan(booked.gate.gateId);
  const fired: { day: number; severity: string }[] = [];
  let exitDay = -1;
  for (const t of s.ticks.slice(1)) {
    for (const a of await s.orch.tick(t)) fired.push({ day: a.day, severity: a.severity });
    if (s.orch.pending?.kind === "DECIDE_ALERT") { exitDay = t.day; break; }
  }
  return { ...s, fired, exitDay, ticket: r.gate.payload };
}

describe("Scenario A: 2s10s steepener end to end", () => {
  it("one prompt -> ticket -> book -> plan -> replay -> CRITICAL -> unwind -> post-mortem -> lesson", async () => {
    const s = await runToBreak(SCENARIO_A.tradeDate);
    expect(s.fired.filter((a) => a.day < SCENARIO_A.noAlertBeforeDay)).toEqual([]); // no false positives
    expect(s.exitDay).toBeGreaterThanOrEqual(SCENARIO_A.shockDay);
    expect(s.exitDay).toBeLessThanOrEqual(SCENARIO_A.expectedBreakByDay); // within 2 simulated days
    expect(s.fired.some((a) => a.severity === "CRITICAL")).toBe(true);

    // Gate 3 can't be skipped
    await expect(s.orch.confirmUnwind("nope")).rejects.toThrow(/PM confirmation required/);
    const d = await s.orch.decideAlert(s.orch.pending!.gateId, "take it off", s.ticks[s.exitDay]);
    expect(d.action.action).toBe("UNWIND");
    const done = await s.orch.confirmUnwind(d.gate!.gateId);
    expect(s.orch.trade!.status).toBe("TERMINATED");
    expect(done.postMortem).toMatch(/SIMULATED/);
    expect(done.trust.UST_10Y_AUCTION_TAIL).toBeGreaterThan(1); // self-improvement
    expect(done.trust.UST2Y_MINUS_FF).toBeLessThan(1);

    const audit = await s.repo.auditFor(null);
    const actions = audit.map((a) => a.action);
    for (const a of ["intake.parse", "gate1.confirm", "oms.book", "plan.propose", "gate2.approve", "alert.fire", "gate3.decide", "unwind.confirm", "oms.terminate", "postmortem.write", "memory.lesson"])
      expect(actions).toContain(a);
    expect(audit.every((a) => a.actor && a.rationale)).toBe(true);
  });

  it("the next plan visibly uses learned weights", async () => {
    const first = await runToBreak(SCENARIO_A.tradeDate);
    const d = await first.orch.decideAlert(first.orch.pending!.gateId, "take it off", first.ticks[first.exitDay]);
    await first.orch.confirmUnwind(d.gate!.gateId);
    const second = setup(first.mem);
    const r = await second.orch.intake(SCENARIO_A.pmPrompt, SCENARIO_A.tradeDate);
    if (r.kind !== "gate") throw new Error();
    const b = await second.orch.confirmTicket(r.gate.gateId);
    const payload = (b as { gate: { payload: { weightChanges: { before: number; after: number }[] } } }).gate.payload;
    expect(payload.weightChanges[0].after).toBeGreaterThan(payload.weightChanges[0].before); // supply pillar up
    expect(payload.weightChanges[1].after).toBeLessThan(payload.weightChanges[1].before); // front-end pillar down
  });

  it("post-mortem guardrail rejects unsourced numbers", () => {
    expect(() => assertNumbersSourced("T-00001 2s10s lost $5 on 10y", [5], "T-00001")).not.toThrow();
    expect(() => assertNumbersSourced("lost $7", [5], "T-1")).toThrow(/unsourced/);
  });
});

describe("Scenario B: agent fixes a booking validation error without PM help", () => {
  it("holiday effective date is rolled and resubmitted", async () => {
    const s = setup();
    const r = await s.orch.intake(SCENARIO_B.pmPrompt, SCENARIO_B.tradeDate);
    if (r.kind !== "gate") throw new Error();
    const booked = await s.orch.confirmTicket(r.gate.gateId);
    expect("trade" in booked && booked.trade?.status).toBe("BOOKED");
    expect(s.orch.trade!.ticket.legs.every((l) => l.effective === "2026-12-28")).toBe(true);
    const actions = (await s.repo.auditFor(null)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["oms.reject", "ticket.autofix", "oms.book"]));
    expect(actions.filter((a) => a.startsWith("gate1")).length).toBe(1); // no extra PM step
  });
});

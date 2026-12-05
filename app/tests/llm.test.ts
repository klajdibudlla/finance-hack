import { describe, expect, it } from "vitest";
import { callStructured, LlmValidationError, MockLlm } from "../src/lib/llm";
import { IntakeResult, MonitoringPlan } from "../src/lib/schemas";
import { INTAKE_A, plan } from "../src/fixtures/scenarioA.llm";

describe("every model call is wrapped in deterministic code", () => {
  it("valid output passes on the first attempt", async () => {
    const r = await callStructured(new MockLlm({ intake: INTAKE_A }), "intake", IntakeResult, "s", "u");
    expect(r.attempts).toBe(1);
    expect(r.promptHash).toMatch(/^[0-9a-f]{16}$/);
  });
  it("retries once with the validation error in the prompt, then succeeds", async () => {
    let n = 0;
    const llm = new MockLlm({ intake: () => (n++ === 0 ? '{"kind":"idea"}' : INTAKE_A) });
    const r = await callStructured(llm, "intake", IntakeResult, "s", "u");
    expect(r.attempts).toBe(2);
    expect(llm.calls[1].user).toMatch(/failed schema validation/);
  });
  it("fails twice -> surfaced as LlmValidationError", async () => {
    await expect(callStructured(new MockLlm({ intake: "not json" }), "intake", IntakeResult, "s", "u")).rejects.toBeInstanceOf(LlmValidationError);
  });
  it("rejects indicators outside the declared data catalog", () => {
    const p = JSON.parse(plan("T-1", "2027-01-06"));
    p.pillars[0].indicators[0].catalogKey = "MADE_UP_SERIES";
    expect(MonitoringPlan.safeParse(p).success).toBe(false);
    expect(MonitoringPlan.safeParse(JSON.parse(plan("T-1", "2027-01-06"))).success).toBe(true);
  });
});

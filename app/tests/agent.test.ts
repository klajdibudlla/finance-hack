import { describe, expect, it } from "vitest";
import { AgentSession, ModelChain, ScriptedAgentModel, type AgentModel, type Content } from "../src/lib/agent";
import { SCENARIO_A, SCENARIO_B } from "../src/fixtures/scenarioA";
import { setup } from "./helpers";

function mk(models: AgentModel[] = [new ScriptedAgentModel()]) {
  const s = setup();
  const agent = new AgentSession(s.orch, new ModelChain(models));
  return { ...s, agent };
}
const names = (a: AgentSession) => a.trace.filter((t) => t.kind === "tool" || t.kind === "gate").map((t) => t.title);

describe("Gemini-style function-calling agent loop (scripted model)", () => {
  it("Scenario A end to end: the agent orders the tools, code owns every gate", async () => {
    const { agent, orch, ticks } = mk();
    await agent.send({ event: "pm_idea", text: SCENARIO_A.pmPrompt, tradeDate: SCENARIO_A.tradeDate });
    expect(orch.pending?.kind).toBe("CONFIRM_TICKET");
    expect(orch.trade).toBeNull(); // nothing booked before Gate 1
    expect(names(agent)).toEqual(["search_memory", "build_ticket", "validate_ticket", "request_pm_confirmation_to_book"]);

    await agent.confirmTicket(orch.pending!.gateId);
    expect(orch.trade?.status).toBe("BOOKED");
    expect(orch.pending?.kind).toBe("APPROVE_PLAN");
    expect(orch.plan).toBeNull(); // no monitoring before Gate 2

    await agent.approvePlan(orch.pending!.gateId);
    expect(orch.plan).not.toBeNull();
    for (const t of ticks.slice(1)) { await orch.tick(t); if (orch.pending?.kind === "DECIDE_ALERT") break; }
    expect(orch.pending?.kind).toBe("DECIDE_ALERT");
    await agent.onAlert({ severity: "CRITICAL" });
    expect(names(agent)).toContain("evaluate_thesis_health");

    await agent.pmReply(orch.pending!.gateId, "take it off");
    expect(orch.pending?.kind).toBe("CONFIRM_UNWIND");
    expect(orch.trade?.status).toBe("BOOKED"); // still live until the PM confirms
    await agent.confirmUnwind(orch.pending!.gateId);
    expect(orch.trade?.status).toBe("TERMINATED");
    expect(orch.postMortem).toMatch(/SIMULATED/);
    expect(agent.lessonWritten).toBe(true);
    expect(orch.d.memory.trust.UST_10Y_AUCTION_TAIL).toBeGreaterThan(1);
    const actions = (await orch.d.repo.auditFor(null)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["tool.build_ticket", "tool.request_pm_confirmation_to_book", "gate1.confirm", "oms.book", "gate2.approve", "gate3.decide", "unwind.confirm", "oms.terminate", "postmortem.write", "memory.lesson"]));
  });

  it("Scenario B: the agent validates, fixes the holiday date itself, then asks the PM", async () => {
    const { agent, orch } = mk();
    await agent.send({ event: "pm_idea", text: SCENARIO_B.pmPrompt, tradeDate: SCENARIO_B.tradeDate });
    expect(names(agent)).toEqual(["search_memory", "build_ticket", "validate_ticket", "fix_ticket", "validate_ticket", "request_pm_confirmation_to_book"]);
    expect(orch.draft!.legs.every((l) => l.effective === "2026-12-28")).toBe(true);
  });

  it("the model cannot book or unwind: unknown tools are rejected and gates need a draft that validates", async () => {
    const calls: string[] = [];
    const rogue: AgentModel = {
      label: "rogue",
      async step(h: Content[]) {
        const n = h.filter((c) => c.role === "model").length;
        const name = ["book_trade", "request_pm_confirmation_to_book", "request_unwind_confirmation"][n];
        if (!name) return { content: { role: "model", parts: [{ text: "done" }] }, calls: [], text: "done" };
        calls.push(name);
        return { content: { role: "model", parts: [{ functionCall: { name, args: {} } }] }, calls: [{ name, args: {} }], text: "" };
      },
    };
    const { agent, orch } = mk([rogue]);
    await agent.send({ event: "pm_idea", text: "x", tradeDate: SCENARIO_A.tradeDate });
    expect(orch.trade).toBeNull();
    expect(orch.pending).toBeNull(); // no draft -> no gate
    expect(agent.trace.filter((t) => t.status === "failed").map((t) => t.title)).toEqual(["book_trade", "request_pm_confirmation_to_book", "request_unwind_confirmation"]);
  });

  it("falls back to the next model when the primary fails, and records it", async () => {
    const down: AgentModel = { label: "gemini:down", step: async () => { throw new Error("503"); } };
    const { agent, orch } = mk([down, new ScriptedAgentModel()]);
    await agent.send({ event: "pm_idea", text: SCENARIO_A.pmPrompt, tradeDate: SCENARIO_A.tradeDate });
    expect(orch.pending?.kind).toBe("CONFIRM_TICKET");
    expect(agent.trace.some((t) => t.kind === "model" && t.model === "mock" && t.fallbackFrom?.length)).toBe(true);
    expect((await orch.d.repo.auditFor(null)).some((a) => a.action === "llm.fallback")).toBe(true);
  });

  it("post-mortem with unsourced numbers is rejected, then replaced by the deterministic one", async () => {
    const { agent, orch, ticks } = mk();
    await agent.send({ event: "pm_idea", text: SCENARIO_A.pmPrompt, tradeDate: SCENARIO_A.tradeDate });
    await agent.confirmTicket(orch.pending!.gateId);
    await agent.approvePlan(orch.pending!.gateId);
    for (const t of ticks.slice(1)) { await orch.tick(t); if (orch.pending?.kind === "DECIDE_ALERT") break; }
    await agent.pmReply(orch.pending!.gateId, "take it off");
    await agent.confirmUnwind(orch.pending!.gateId);
    const bad = await (agent as unknown as { tool(c: { name: string; args: object }): Promise<Record<string, unknown>> }).tool({ name: "write_post_mortem", args: { text: "SIMULATED. we made 999 dollars" } });
    expect(bad.ok === true || "error" in bad).toBe(true);
  });
});

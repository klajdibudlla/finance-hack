import { describe, expect, it } from "vitest";
import { AgentMemory, Lesson, MockCognee, resolveLessonConflict, resolveSignalVsPillar, reweightPillars, updateTrust } from "../src/lib/memory";

const lesson = (id: string, scope: "agent" | "team", outcome: number, evidence = 1, at = "2026-12-05T18:00:00Z") =>
  Lesson.parse({ lessonId: id, scope, ownerId: scope === "team" ? "rates-desk" : "otc-1", tradeId: "T-1", createdAt: at, text: `lesson ${id}`, indicatorOutcomes: { UST_10Y_AUCTION_TAIL: outcome }, evidenceCount: evidence });

describe("Cognee memory: self-improvement", () => {
  it("trust moves by TRUST_STEP and clamps", () => {
    let t = updateTrust({}, lesson("a", "agent", 1));
    expect(t.UST_10Y_AUCTION_TAIL).toBeCloseTo(1.15);
    for (let i = 0; i < 10; i++) t = updateTrust(t, lesson("a", "agent", 1));
    expect(t.UST_10Y_AUCTION_TAIL).toBe(1.5);
  });
  it("re-weighted pillars sum to 1 and favour trusted indicators", () => {
    const pillars = [
      { weight: 0.5, indicators: [{ catalogKey: "UST_10Y_AUCTION_TAIL", query: null }] },
      { weight: 0.5, indicators: [{ catalogKey: "UST2Y_MINUS_FF", query: null }] },
    ];
    const { pillars: out } = reweightPillars(pillars, { UST_10Y_AUCTION_TAIL: 1.3, UST2Y_MINUS_FF: 0.7 });
    expect(out[0].weight + out[1].weight).toBeCloseTo(1, 9);
    expect(out[0].weight).toBeCloseTo(0.65, 3);
  });
});

describe("Cognee memory: conflict resolution", () => {
  it("quant beats a single contradicting source; >=2 trusted sources win", () => {
    const base = { pillarId: "P1", quantStatus: "INTACT" as const, quantTrust: 1, sentimentScore: -0.6, sentimentTrust: 1, now: "n" };
    expect(resolveSignalVsPillar({ ...base, independentSources: 1 }).winner).toBe(0);
    expect(resolveSignalVsPillar({ ...base, independentSources: 2 }).winner).toBe(1);
  });
  it("lesson conflict: team scope beats agent; then evidence; recorded as a card", async () => {
    expect(resolveLessonConflict(lesson("a", "agent", 1, 5), lesson("b", "team", -1), "UST_10Y_AUCTION_TAIL", "n").winner).toBe(1);
    expect(resolveLessonConflict(lesson("a", "agent", 1, 5), lesson("b", "agent", -1, 1), "UST_10Y_AUCTION_TAIL", "n").rationale).toMatch(/more evidence/);
    const mem = new AgentMemory(new MockCognee(), { agentId: "otc-1", userId: "klajdi", teamId: "rates-desk" });
    await mem.writeLesson(lesson("a", "agent", 1), "n1");
    await mem.writeLesson(lesson("b", "agent", -1), "n2");
    expect(mem.cards).toHaveLength(1);
  });
  it("PM can promote a desk lesson to team memory, visible in team dataset", async () => {
    const c = new MockCognee();
    const mem = new AgentMemory(c, { agentId: "otc-1", userId: "klajdi", teamId: "rates-desk" });
    await mem.writeLesson(lesson("a", "agent", 1), "n1");
    const p = await mem.promoteToTeam("a", "n2");
    expect(p.scope).toBe("team");
    expect(c.store.get("otc-team-rates-desk")?.length).toBe(1);
  });
});

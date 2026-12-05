import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentMemory, CogneeCloud, Lesson } from "../src/lib/memory";

afterEach(() => vi.unstubAllGlobals());

describe("CogneeCloud matches the live REST shapes", () => {
  it("flattens [{dataset_name, search_result: [...]}] for both string and chunk results", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([
      { dataset_name: "d", search_result: ["answer text", { text: "chunk text", id: "x" }] },
    ]), { status: 200 })));
    const hits = await new CogneeCloud("https://t.example", "k").search("q", ["d"]);
    expect(hits.map((h) => h.text)).toEqual(["answer text", "chunk text"]);
  });
  it("search on a dataset that does not exist yet is just empty", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"detail":"Dataset(s) not found: x"}', { status: 404 })));
    expect(await new CogneeCloud("https://t.example", "k").search("q", ["x"])).toEqual([]);
  });
  it("memory writes/recall never break the flow when Cognee errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
    const mem = new AgentMemory(new CogneeCloud("https://t.example", "k"), { agentId: "a", userId: "u", teamId: "t" });
    await mem.writeLesson(Lesson.parse({ lessonId: "L", scope: "agent", ownerId: "a", tradeId: "T", createdAt: "n", text: "x", indicatorOutcomes: { A: 1 }, evidenceCount: 1 }), "n");
    expect(await mem.recall("q")).toEqual([]);
    expect(mem.trust.A).toBeCloseTo(1.15);
    expect(mem.remoteErrors.length).toBeGreaterThan(0);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { callStructured, GeminiLlm, llmFromEnv, MockLlm, stripFence } from "../src/lib/llm";
import { IntakeResult } from "../src/lib/schemas";
import { INTAKE_A } from "../src/fixtures/scenarioA.llm";
import { Orchestrator } from "../src/lib/orchestrator";
import { setup } from "./helpers";

afterEach(() => vi.unstubAllGlobals());
const ok = (text: string, extra: object[] = []) => new Response(JSON.stringify({ candidates: [{ content: { parts: [...extra, { text }] } }] }), { status: 200 });

describe("GeminiLlm (REST v1beta generateContent)", () => {
  it("sends x-goog-api-key + JSON mode, skips thought parts, strips code fences", async () => {
    const f = vi.fn(async () => ok("```json\n" + INTAKE_A + "\n```", [{ text: "thinking...", thought: true }]));
    vi.stubGlobal("fetch", f);
    const r = await callStructured(new GeminiLlm("KEY", "gemini-x", { baseDelayMs: 1 }), "intake", IntakeResult, "s", "u");
    expect(r.value.kind).toBe("idea");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v1beta/models/gemini-x:generateContent");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("KEY");
    expect(JSON.parse(init.body as string).generationConfig.responseMimeType).toBe("application/json");
    expect(stripFence("```json\n{}\n```")).toBe("{}");
  });
  it("retries 503 then succeeds; gives up after N tries", async () => {
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (n++ < 2 ? new Response("high demand", { status: 503 }) : ok("{}"))));
    expect(await new GeminiLlm("K", "m", { baseDelayMs: 1, retries: 3 }).complete("intake", "s", "u")).toBe("{}");
    expect(n).toBe(3);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("x", { status: 503 })));
    await expect(new GeminiLlm("K", "m", { baseDelayMs: 1, retries: 2 }).complete("intake", "s", "u")).rejects.toThrow(/unavailable after 2/);
  });
  it("does not retry a 400", async () => {
    const f = vi.fn(async () => new Response("bad", { status: 400 }));
    vi.stubGlobal("fetch", f);
    await expect(new GeminiLlm("K", "m", { baseDelayMs: 1 }).complete("intake", "s", "u")).rejects.toThrow(/HTTP 400/);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("llmFromEnv builds gemini -> fallback model -> mock chain", () => {
    const mock = new MockLlm({});
    const c = llmFromEnv(mock, { LLM_PROVIDER: "gemini", GEMINI_API_KEY: "k", GEMINI_MODEL: "a", GEMINI_FALLBACK_MODEL: "b" });
    expect([c.primary.label, ...c.fallbacks.map((x) => x.label)]).toEqual(["gemini:a", "gemini:b", "mock"]);
    expect(llmFromEnv(mock, {}).primary).toBe(mock);
  });
});

describe("orchestrator never crashes the demo on LLM failure", () => {
  it("falls back primary -> next client when the primary is down or returns invalid JSON; audits it", async () => {
    const s = setup();
    const down = new MockLlm({}); // throws for every task
    const bad = { label: "gemini:bad", complete: async () => "not json" };
    const o = new Orchestrator({ ...(s.orch as unknown as { d: ConstructorParameters<typeof Orchestrator>[0] }).d, llm: bad, llmFallbacks: [down, s.llm] });
    const r = await o.intake("2s10s steepener", "2026-12-07");
    expect(r.kind).toBe("gate");
    expect(o.llmServed[0]).toMatchObject({ task: "intake", label: "mock" });
    expect(o.llmServed[0].fellBackFrom.length).toBe(2);
    expect((await s.repo.auditFor(null)).some((a) => a.action === "llm.fallback")).toBe(true);
  });
});

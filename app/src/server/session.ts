/** One in-process demo session (single PM, single trade). Wires providers from env; all mocks when no keys. */
import { MockOms } from "../lib/booking";
import { computeFromEnv } from "../lib/compute";
import { llmFromEnv, MockLlm } from "../lib/llm";
import { AgentMemory, cogneeFromEnv } from "../lib/memory";
import { MemoryRepo, repoFromEnv, type Repo } from "../lib/store";
import { Orchestrator } from "../lib/orchestrator";
import { generateScenarioA, SCENARIO_A, type Tick } from "../fixtures/scenarioA";
import { INTAKE_A, plan, POST_MORTEM_A } from "../fixtures/scenarioA.llm";

type Session = { orch: Orchestrator; repo: Repo; ticks: Tick[]; day: number; memory: AgentMemory };
const g = globalThis as unknown as { __otc?: Promise<Session> };

const dbState = globalThis as unknown as { __otcDb?: string };

export function providers() {
  const e = process.env;
  return {
    llm: e.LLM_PROVIDER === "gemini" && e.GEMINI_API_KEY ? `gemini:${e.GEMINI_MODEL || "gemini-3.8-flash"}${e.GEMINI_FALLBACK_MODEL ? ` (fallback ${e.GEMINI_FALLBACK_MODEL}, then mock)` : " (fallback mock)"}` : e.LLM_PROVIDER === "xai" && e.XAI_API_KEY ? "xai" : "mock",
    db: dbState.__otcDb ?? (e.MONGODB_URI ? "mongo (connecting)" : "in-memory"),
    memory: e.MEMORY_PROVIDER === "cognee" && e.COGNEE_API_KEY ? "cognee-cloud" : "mock",
    compute: e.COMPUTE_PROVIDER === "archil" && e.ARCHIL_API_KEY ? "archil" : "local",
  };
}

async function create(memory?: AgentMemory): Promise<Session> {
  const { ticks, headlines } = generateScenarioA();
  const maskErr = (m: string) => m.replace(/\/\/[^\s@/]+:[^\s@]+@/g, "//***@").slice(0, 120);
  const repo = await repoFromEnv()
    .then((r) => { dbState.__otcDb = process.env.MONGODB_URI ? "mongo" : "in-memory"; return r; })
    .catch((e: Error) => { dbState.__otcDb = `in-memory (mongo failed: ${maskErr(e.message)})`; console.error("[otc] MongoDB unavailable, falling back to in-memory:", maskErr(e.message)); return new MemoryRepo(); });
  for (const h of headlines) await repo.insert("news", { ...h });
  const mock = new MockLlm({
    intake: INTAKE_A,
    thesis: (u) => { const j = JSON.parse(u); return plan(j.tradeId, j.reviewDate); },
    post_mortem: (u) => POST_MORTEM_A("T-00001", (u.match(/^FACTS: (.*)$/m)?.[1] ?? "")),
  });
  const chain = llmFromEnv(mock);
  const mem = memory ?? new AgentMemory(cogneeFromEnv(), { agentId: "otc-1", userId: "klajdi", teamId: "rates-desk" });
  const orch = new Orchestrator({ llm: chain.primary, llmFallbacks: chain.fallbacks, repo, oms: new MockOms(), compute: computeFromEnv(), memory: mem, entryTick: ticks[0], headlines, now: () => new Date().toISOString() });
  return { orch, repo, ticks, day: 0, memory: mem };
}

export function session() {
  return (g.__otc ??= create());
}
/** New trade, same memory: shows the next plan using learned weights. */
export async function resetKeepMemory() {
  const old = await session();
  g.__otc = create(old.memory);
  return g.__otc;
}
export { SCENARIO_A };

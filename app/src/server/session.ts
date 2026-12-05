/** One in-process demo session (single PM, single trade). Wires providers from env; all mocks when no keys. */
import { MockOms } from "../lib/booking";
import { computeFromEnv } from "../lib/compute";
import { llmFromEnv, MockLlm } from "../lib/llm";
import { AgentMemory, cogneeFromEnv } from "../lib/memory";
import { repoFromEnv, type Repo } from "../lib/store";
import { Orchestrator } from "../lib/orchestrator";
import { AgentSession, GeminiAgentModel, ModelChain, ScriptedAgentModel, type AgentModel } from "../lib/agent";
import { generateScenarioA, SCENARIO_A, type Tick } from "../fixtures/scenarioA";
import { INTAKE_A, plan, POST_MORTEM_A } from "../fixtures/scenarioA.llm";

export type Session = { orch: Orchestrator; agent: AgentSession; repo: Repo; ticks: Tick[]; day: number; memory: AgentMemory };
const g = globalThis as unknown as { __otc?: Promise<Session>; __otcRepo?: Repo };

const geminiModels = (e = process.env) =>
  e.LLM_PROVIDER === "gemini" && e.GEMINI_API_KEY
    ? [e.GEMINI_MODEL || "gemini-3.5-flash-lite", e.GEMINI_FALLBACK_MODEL].filter((m, i, a): m is string => !!m && a.indexOf(m) === i)
    : [];

export function providers() {
  const e = process.env;
  const models = geminiModels(e);
  return {
    llm: models.length ? `gemini:${models[0]}${models[1] ? ` (fallback ${models[1]}, then mock)` : " (fallback mock)"}` : "mock",
    db: (g.__otcRepo as { status?: string } | undefined)?.status ?? (e.MONGODB_URI ? "mongo (connecting)" : "in-memory"),
    memory: e.MEMORY_PROVIDER === "cognee" && e.COGNEE_API_KEY ? "cognee-cloud" : "mock",
    compute: "local",
  };
}

async function create(memory?: AgentMemory): Promise<Session> {
  const { ticks, headlines } = generateScenarioA();
  const repo = await repoFromEnv();
  g.__otcRepo = repo;
  for (const h of headlines) await repo.upsert("news", "newsId", h.newsId, { ...h });
  const mock = new MockLlm({
    intake: INTAKE_A,
    thesis: (u) => { const j = JSON.parse(u); return plan(j.tradeId, j.reviewDate); },
    post_mortem: (u) => POST_MORTEM_A("T-00001", (u.match(/^FACTS: (.*)$/m)?.[1] ?? "")),
  });
  const chain = llmFromEnv(mock);
  const mem = memory ?? new AgentMemory(cogneeFromEnv(), { agentId: "otc-1", userId: "klajdi", teamId: "rates-desk" });
  const orch = new Orchestrator({ llm: chain.primary, llmFallbacks: chain.fallbacks, repo, oms: new MockOms(), compute: computeFromEnv(), memory: mem, entryTick: ticks[0], headlines, now: () => new Date().toISOString() });
  const models: AgentModel[] = [...geminiModels().map((m) => new GeminiAgentModel(process.env.GEMINI_API_KEY!, m)), new ScriptedAgentModel()];
  const agent = new AgentSession(orch, new ModelChain(models));
  return { orch, agent, repo, ticks, day: 0, memory: mem };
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

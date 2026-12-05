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

export function providers() {
  const e = process.env;
  return {
    llm: e.LLM_PROVIDER === "xai" && e.XAI_API_KEY ? "xai" : "mock",
    db: e.MONGODB_URI ? "atlas" : "in-memory",
    memory: e.MEMORY_PROVIDER === "cognee" && e.COGNEE_API_KEY ? "cognee-cloud" : "mock",
    compute: e.COMPUTE_PROVIDER === "archil" && e.ARCHIL_API_KEY ? "archil" : "local",
  };
}

async function create(memory?: AgentMemory): Promise<Session> {
  const { ticks, headlines } = generateScenarioA();
  const repo = await repoFromEnv().catch(() => new MemoryRepo());
  for (const h of headlines) await repo.insert("news", { ...h });
  const mock = new MockLlm({
    intake: INTAKE_A,
    thesis: (u) => { const j = JSON.parse(u); return plan(j.tradeId, j.reviewDate); },
    post_mortem: (u) => POST_MORTEM_A("T-00001", u.replace(/^FACTS: /, "")),
  });
  const mem = memory ?? new AgentMemory(cogneeFromEnv(), { agentId: "otc-1", userId: "klajdi", teamId: "rates-desk" });
  const orch = new Orchestrator({ llm: llmFromEnv(mock), repo, oms: new MockOms(), compute: computeFromEnv(), memory: mem, entryTick: ticks[0], headlines, now: () => new Date().toISOString() });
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

import { MockOms } from "../src/lib/booking";
import { LocalCompute } from "../src/lib/compute";
import { MockLlm } from "../src/lib/llm";
import { AgentMemory, MockCognee } from "../src/lib/memory";
import { MemoryRepo } from "../src/lib/store";
import { Orchestrator } from "../src/lib/orchestrator";
import { generateScenarioA } from "../src/fixtures/scenarioA";
import { INTAKE_A, plan, POST_MORTEM_A } from "../src/fixtures/scenarioA.llm";

export function setup(memory?: AgentMemory) {
  const { ticks, headlines } = generateScenarioA();
  const repo = new MemoryRepo();
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 11, 5, 18, 0, clock++)).toISOString();
  const llm = new MockLlm({
    intake: INTAKE_A,
    thesis: (u) => { const j = JSON.parse(u); return plan(j.tradeId, j.reviewDate); },
    post_mortem: (u) => POST_MORTEM_A("T-00001", (u.match(/^FACTS: (.*)$/m)?.[1] ?? "")),
  });
  const mem = memory ?? new AgentMemory(new MockCognee(), { agentId: "otc-1", userId: "klajdi", teamId: "rates-desk" });
  const orch = new Orchestrator({ llm, repo, oms: new MockOms(now), compute: new LocalCompute(), memory: mem, entryTick: ticks[0], headlines, now });
  return { orch, repo, ticks, headlines, llm, mem };
}

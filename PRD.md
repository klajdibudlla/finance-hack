# PRD: OTC Trading Assistant (SIMULATED)

tokens& Agentic Finance Hack, NYC, Sat Dec 5 2026. Submissions are due at 4:30 PM ET and finalist demos start at 5:00 PM ET.
The event theme is "Agents bold enough to act and safe enough to trust."
Source: Eli Carter's build spec (Dec 5). Klajdi's decisions override it on the stack (all TypeScript, MongoDB, Cognee, Archil, Coder, liquid-glass UI).

## 1. Problem and user
An OTC rates PM at a hedge fund relies on a human trading assistant to book trades, watch the thesis, flag breaks and take trades off. This agent does that job for the whole life of the trade. **The agent proposes and the PM confirms. Nothing changes state without a PM gate.**

## 2. Principles (what the judges should see)
1. **Every model call is wrapped in deterministic code.** The LLM only does language work: parsing, thesis decomposition, sentiment and prose. Each call goes through `callStructured()`, which validates with Zod, retries once with the validation error in the prompt, then surfaces an error. The prompt hash is written to the audit log.
2. **Deterministic TS does all math.** Curve bootstrap, DV01, DV01-neutral weights, P&L, rule and threshold evaluation, health score, trust re-weighting and conflict resolution are all deterministic. Vitest covers them.
3. **Indicators come from a declared data catalog only.** `CatalogKey` is a Zod enum, so an invented series fails validation. Series the thesis needs but the catalog lacks are listed in `missingSeries`.
4. **No unsourced numbers.** A post-mortem may quote only pricer or observation facts, and `assertNumbersSourced()` rejects anything else.
5. **The audit log is append-only.** Every action records actor, inputs, prompt hash, rationale and result.
6. **A SIMULATED pill is always on screen.** There is no real broker, OMS or money.

## 3. Flow and the 3 PM gates
```
PM free text ─▶ Intake (LLM→Zod) ─▶ Ticket build (deterministic: template, conventions, DV01-neutral notionals)
   ─▶ [GATE 1: confirm ticket] ─▶ Mock OMS book ─(validation error?)─▶ agent autoFix + resubmit (Scenario B)
   ─▶ Thesis → pillars + indicators + limits (LLM→Zod, catalog-only, weights × learned trust)
   ─▶ [GATE 2: approve/edit plan] ─▶ Replay monitor (rules, sentiment via vector-matched news, health, P&L, DV01)
   ─▶ Alert (INFO/WARN/CRITICAL + evidence + labeled suggestion)
   ─▶ [GATE 3: PM decides: "take it off"] ─▶ confirm unwind sheet ─▶ offset + terminate
   ─▶ Post-mortem (LLM, sourced numbers only) ─▶ Lesson → Cognee, trust update → next plan re-weighted
```
The orchestrator (`src/lib/orchestrator.ts`) is the only path to state changes. Each gate has a one-time `gateId`, and calling a state-changing method without the matching pending gate throws `PM confirmation required`.

## 4. Architecture
```mermaid
flowchart LR
  subgraph Coder["Coder workspace (secure, egress allowlist)"]
    subgraph Next["Next.js App Router (TypeScript)"]
      UI["Liquid-glass UI<br/>intake · ticket · pillar rings · alerts · gate sheets · audit drawer · memory cards · SIMULATED"]
      API["Route handlers<br/>/api/session (gates) · /api/replay (SSE) · /api/health"]
      ORCH["Orchestrator<br/>(only path to state, gates)"]
      LLMW["callStructured()<br/>Zod validate · retry once · prompt hash"]
      CORE["Deterministic core<br/>curve · risk/DV01 · rules · booking validation · monitor"]
      OMS["Mock OMS<br/>packages · statuses · idempotency"]
      MEM["AgentMemory<br/>lessons · trust · conflict cards · scopes"]
    end
  end
  XAI["xAI Grok API<br/>(OpenAI-compatible SDK)"]
  MDB[("MongoDB Atlas<br/>trades · statuses · plans · observations<br/>alerts · audit (append-only) · news + $vectorSearch")]
  COG["Cognee Managed Cloud<br/>/api/v1/add_text · cognify · search"]
  ARC["Archil disk.exec<br/>pricing · DV01 · rule-eval jobs"]
  UI <--> API --> ORCH
  ORCH --> LLMW --> XAI
  ORCH --> CORE
  ORCH --> OMS
  ORCH --> MEM --> COG
  CORE -. ComputeRunner .-> ARC
  ORCH --> MDB
```
Every external dependency sits behind a small TS interface with a deterministic mock. The mock is chosen by env var, so `npm run dev` with no keys runs the whole demo.

| Interface | Mock (default) | Real | Switch |
|---|---|---|---|
| `LlmClient` | `MockLlm` (canned Scenario A JSON) | `XaiLlm` (openai SDK, `baseURL=https://api.x.ai/v1`, temp 0 for parsing) | `LLM_PROVIDER=xai` + `XAI_API_KEY` |
| `Repo` | `MemoryRepo` (in-process, brute-force cosine) | `MongoRepo` (Node driver, indexes, Atlas Vector Search) | `MONGODB_URI` |
| `CogneeClient` | `MockCognee` (keyword recall) | `CogneeCloud` (hosted REST, `X-Api-Key`) | `MEMORY_PROVIDER=cognee` + `COGNEE_*` |
| `ComputeRunner` | `LocalCompute` (in-process) | `ArchilCompute` (`disk` SDK, `disk.exec`) | `COMPUTE_PROVIDER=archil` + `ARCHIL_*` |

## 5. Sponsor roles
- **Coder** is the secure workspace where the agent and the humans build and run. The app runs inside a Coder workspace, and the template sets an **egress allowlist** (api.x.ai, the Atlas host, the Cognee tenant host, the Archil API, npm registry). It is built with Coder Agents using the event's free Claude models, plus pstack/poteto-mode skills. Demo line: "the agent can only reach what the desk allowlisted."
- **MongoDB Atlas** is the system of record. It has the collections `trades`, `statuses`, `plans`, `observations`, `alerts`, `audit` (insert-only, with no update or delete in the Repo interface), `news`, `lessons` and `resolutions`. A `news_vector` Atlas Vector Search index (256-d, cosine, filter on `date`) matches headlines to each pillar statement with `$vectorSearch`. Embeddings are deterministic hashed bag-of-words, so they need no key and give identical results in the mock and in Atlas. Klajdi creates the cluster with his promo credits.
- **Cognee** is the agent's memory. It is designed for the two judging criteria:
  - **Self-improvement.** After each post-mortem, `deriveLesson()` scores each indicator deterministically: +1 if it broke first, +0.5 if it broke later, and −0.5 if it never broke on a trade that lost. `updateTrust()` moves each indicator's trust by ±0.15, clamped to the range 0.2–1.5. The lesson text goes to Cognee with `add_text` and then `cognify`. The **next plan** recalls lessons with `search`, and `reweightPillars()` multiplies pillar weights by mean indicator trust and renormalises. Gate 2 shows each pillar's weight change as **before → after** (tested: supply pillar up, front-end pillar down).
  - **Conflict resolution.** (a) **Signal vs pillar**: when news or sentiment contradicts a pillar that quant indicators still call INTACT, `resolveSignalVsPillar()` keeps the quant status unless at least 2 independent sources contradict it and sentiment trust is at least quant trust. (b) **Lesson vs lesson**: when two lessons disagree on an indicator, `resolveLessonConflict()` picks a winner by scope (team > user > agent), then evidence count, then recency. Both write a `ResolutionCard` (sides, winner, decision, rationale), which is stored and shown as a glass card in the UI.
  - **Scopes.** Datasets are `otc-agent-<agentId>`, `otc-user-<userId>` and `otc-team-<teamId>`. Recall searches all three. **Promote to team** is a PM-only button that copies a desk lesson into the team dataset, so other agents can use it.
  - **API.** Cognee Managed Cloud is reached over hosted REST from TypeScript, with no Python and no sidecar. It uses `POST {COGNEE_BASE_URL}/api/v1/add_text {textData[], datasetName, node_set}`, `POST /api/v1/cognify {datasets, run_in_background:false}` and `POST /api/v1/search {query, datasets, search_type:"HYBRID_COMPLETION"}`. The headers are `X-Api-Key` and `X-Tenant-Id` (per docs.cognee.ai/cognee-cloud/http-api).
- **Archil** runs the deterministic jobs (`price`, `dv01`, `steepener_legs`, `rule_step`) in a Firecracker microVM next to the data. It uses `disk.exec` from the `disk` npm SDK with `network.egress.default = "deny"`. Each job's input JSON is written with `putObject`, so every computation leaves a file trail on the disk. The same `runJobLocally` function backs the local mock, so results are identical either way.
- **xAI Grok** does the language work: intake parsing, thesis decomposition, sentiment scoring with a one-line reason, PM reply fallback parsing, and post-mortem and lesson prose.
- **Monk (judge)**: we show the `callStructured` wrapper, the retry-once test, the catalog-enum rejection test and the number-sourcing guardrail.

## 6. Data model (Zod, `src/lib/schemas.ts`, `memory.ts`)
- `Ticket`: template, direction, targetDv01, dv01Neutral, tradeDate, counterparty, clearingVenue, csa, `legs[]`, defaultsApplied, thesisText.
- `Leg`: payReceive, tenorYears, notional, fixedRate, index, effective, maturity, dayCount, payFreq, bdc, calendar, resetLagDays, dv01 (pricer-filled).
- `MonitoringPlan`: 2–5 `Pillar`s (weights sum to 1), plus `limits` (stop USD and bp, take-profit, max hold, review date, rationale) and `missingSeries`.
- `Pillar`: statement, rationale, weight, status INTACT/WEAKENING/BROKEN, and 1–4 `Indicator`s (quant/event with `catalogKey`, or sentiment with a query, plus a rule and a rationale).
- `Rule`: threshold (with consecutive-breach hysteresis), event (fires immediately), or sentiment (decayed aggregate, 2 readings below the break level).
- `Alert`: severity, trigger, message, evidence (values vs thresholds, headlines with source and link), pnlUsd, dv01, healthScore, suggestedAction, `suggestionIsSuggestion: true`, pmResponse.
- `AuditEvent`: tradeId, ts, actor PM/AGENT/SYSTEM, action, inputs, promptHash, rationale, result.
- `Lesson`: scope, ownerId, indicatorOutcomes, evidenceCount, promotedFrom.
- `TrustTable` and `ResolutionCard`.

## 7. Demo script (5 min)
**Scenario A, the hero: 2s10s SOFR steepener, end to end.** The PM prompt is the spec's intake example.
1. Paste "Put on a 2s10s steepener, 100k DV01, cleared at LCH. Thesis: term premium rebuilds…". The ticket preview shows receive 2y $527mm (DV01 −99,962) and pay 10y $122mm (DV01 +99,640). It is DV01-neutral, in round lots, and lists its defaults.
2. **Gate 1** Confirm. The trade books as `T-00001 BOOKED`.
3. **Gate 2** shows 3 pillars: supply/auction tails (0.4), front-end cuts priced (0.3), and term premium (spread plus fiscal-worry sentiment) (0.3). The plan flags that the ACM term premium series is not in the catalog. Approve it.
4. **Run replay** (SSE). The rings stay green through day 30, with no false positives. Day 34 sends an INFO alert as sentiment weakens. On day 35 a 10y auction stops through by 2.5bp and fiscal-worry headlines turn, so supply and term premium go **BROKEN**, health drops to 30 and a **CRITICAL** alert fires with headlines and links, P&L −$878k, and the suggestion "UNWIND".
5. **Gate 3**: type "take it off" (parsed deterministically, LLM only as a fallback). Confirm the unwind sheet. An offset is booked, the trade goes TERMINATED, and a post-mortem appears with only sourced numbers.
6. **Cognee beat.** A lesson card appears, and the trust table shows auction tail 1.15 and fiscal sentiment 1.15 (up), 2y−FF 0.925 and 2s10s 0.925 (down). Click **Promote to team**. Click **New trade (keep memory)** and resend, and Gate 2 now shows weights changed from **0.4 to a higher value** and from **0.3 to a lower value**. If two lessons conflict, a conflict-resolution card is shown.
7. Open the **Audit drawer**. Every step is there with actor, rationale and prompt hash.

**Scenario B: the agent fixes a booking error on its own.** Send the same prompt with trade date **Dec 23 2026**. Naive T+2 lands on **Dec 25 (USNY holiday)**, so the OMS rejects it with `EFFECTIVE_ON_HOLIDAY`. The agent rolls the date to **Dec 28** and resubmits, and the trade books. The audit shows `oms.reject → ticket.autofix → oms.book` with no extra PM step.

> Note: in Eli's spec, Scenario A is a 5y payer ("higher for longer") and Scenario B is the 2s10s steepener with the holiday fix. Per Klajdi's decision, the steepener is the hero, and Scenario B is the same steepener on a holiday spot date. Both Done-when timing criteria (break around day 35, no alert before day 30) are applied to the steepener fixture.

## 8. Done when (from the spec), with status
| # | Criterion | Status in scaffold |
|---|---|---|
| 1 | Scenario A runs end to end from one free-text prompt: ticket, booking, plan, replay, CRITICAL alert, unwind, post-mortem | ✅ test plus HTTP smoke test (mock LLM) |
| 2 | Scenario B books a DV01-neutral steepener, hits a validation error, and the agent fixes it without PM help | ✅ test |
| 3 | Every LLM output passes validation (Zod in place of Pydantic) or is retried once, then surfaced as an error | ✅ test |
| 4 | The planted break is detected within 2 simulated days of the shock | ✅ day 35 (shock day) |
| 5 | No alert fires on Scenario A before day 30 | ✅ test |
| 6 | Unit tests pass for pricing, DV01 weights, booking validation and rule evaluation | ✅ 29 tests |
| 7 | Every action appears in the audit log with actor and rationale | ✅ test |
| 8 | `make demo` starts the full app on a clean machine with only an xAI key set | ✅ runs with **no** keys. ⚠ The real xAI prompts aren't written or tuned yet |

## 9. Remaining work (in order, cut from the bottom)
1. Real xAI prompts for intake, thesis, sentiment and post-mortem, with few-shot examples matching the Zod schemas, kept behind `LLM_PROVIDER=xai`. The canned mocks remain the fallback for the live demo.
2. Atlas: create the cluster, set `MONGODB_URI`, run once to create the indexes and `news_vector`, and seed news.
3. Cognee Cloud: set the keys, then verify `add_text`, `cognify` and `search` response shapes against the live tenant.
4. Archil: `npm i disk`, bundle `runJobLocally` into `jobs/runner.mjs` on the disk, and verify the env var names.
5. A Coder template egress allowlist and a screenshot of it for the write-up.
6. UI polish: plan editing at Gate 2, a spread chart, and wiring signal-vs-pillar resolution cards into the monitor loop (the function and test exist).
7. Demo video, write-up and submission form.
8. Stretch (cut first): Scenario C swaption, Slack webhook, live FRED data.

## 10. Risks and fallbacks
| Risk | Fallback |
|---|---|
| xAI output fails Zod twice live | The mock LLM is the default, and the demo runs keyless. Show `XaiLlm` on one call only |
| No Atlas cluster in time, or vector index build lag | `MemoryRepo` has the same interface. Show Atlas in the write-up with the index definition |
| Cognee Cloud key or response shape mismatch | `MockCognee` has the same interface. Trust and conflict logic is deterministic and local, so the prize story holds |
| Archil key or SDK issues (Node ≥ 22.19 required) | `LocalCompute` runs the identical `runJobLocally` |
| The Coder workspace can't reach hosts | Run the demo locally with mocks. Coder remains the build environment story |
| Time | The scaffold already passes Done-when 1–7 with mocks. Work only adds real providers and polish |

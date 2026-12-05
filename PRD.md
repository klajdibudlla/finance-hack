# PRD: Tenor, your copilot for OTC trades (simulated market data)

tokens& Agentic Finance Hack, NYC, Sat Dec 5 2026. Submissions are due at 4:30 PM ET and finalist demos start at 5:00 PM ET.
The event theme is "Agents bold enough to act and safe enough to trust."
Source: Eli Carter's build spec (Dec 5). The team's decisions override it on the stack (all TypeScript, MongoDB, Cognee, Gemini, Coder, liquid-glass UI).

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
  subgraph Coder["Coder workspace (build + run)"]
    subgraph Next["Next.js App Router (TypeScript)"]
      UI["Guided UI: 8-step stepper · ticket · thesis health + chart · alerts · assistant activity · recap · audit drawer"]
      API["Route handlers<br/>/api/act (SSE: trace + snapshot) · /api/replay (SSE) · /api/session · /api/health"]
      AG["AgentSession<br/>Gemini function-calling loop · 17 tools · model chain"]
      ORCH["Orchestrator<br/>(only path to state; owns the 3 PM gates)"]
      LLMW["callStructured()<br/>Zod validate · retry once · prompt hash"]
      CORE["Deterministic core<br/>curve · risk/DV01 · rules · booking validation · monitor"]
      OMS["Mock OMS<br/>packages · statuses · idempotency"]
      MEM["AgentMemory<br/>lessons · trust · conflict cards · scopes"]
    end
  end
  GEM["Google Gemini API<br/>gemini-3.5-flash-lite → gemini-flash-lite-latest → scripted"]
  MDB[("MongoDB Atlas<br/>trades · statuses · plans · observations<br/>alerts · audit (append-only) · notes · news + $vectorSearch")]
  COG["Cognee Managed Cloud<br/>add_text · cognify · search"]
  UI <--> API --> AG --> ORCH
  AG --> GEM
  ORCH --> LLMW --> GEM
  ORCH --> CORE
  ORCH --> OMS
  ORCH --> MEM --> COG
  ORCH --> MDB
```
The model decides *which tool to call next*; code decides *what is allowed*. Booking, plan activation and unwind only happen through gate tools that the PM must confirm in the UI, and the model has no tool that books or terminates directly. Every external dependency sits behind a small TS interface with a deterministic fallback, so the demo never crashes.

| Interface | Fallback | Real | Switch |
|---|---|---|---|
| `AgentModel` / `LlmClient` | `ScriptedAgentModel` / `MockLlm` | `GeminiAgentModel` / `GeminiLlm` (REST v1beta `generateContent`, function calling, JSON mode, retries on 429/5xx, 8s timeout) | `LLM_PROVIDER=gemini` + `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` |
| `Repo` | `MemoryRepo` (in-process, brute-force cosine) | `MongoRepo` via `ResilientRepo` (Node driver, indexes, Atlas Vector Search; retries a failed connection) | `MONGODB_URI`, `MONGODB_DB` |
| `CogneeClient` | `MockCognee` (keyword recall) | `CogneeCloud` (hosted REST, `X-Api-Key`, `X-Tenant-Id`) | `MEMORY_PROVIDER=cognee` + `COGNEE_*` |
| `ComputeRunner` | `LocalCompute` (in-process) | (Archil dropped from scope) | n/a |

## 5. Sponsor roles
- **Coder** is the workspace the app was built and runs in (`tech-stack-builder-d7c6`), with Coder Agents used during the build. An egress allowlist (Gemini, Atlas, Cognee, npm) is the intended production posture; it is not configured in the hackathon template.
- **MongoDB Atlas** is the system of record: `trades`, `statuses`, `plans`, `observations`, `alerts`, `audit` (insert-only; the Repo interface has no update/delete for it), `news`, `notes`, `lessons`, `resolutions`. The agent can query it through the `mongo_find` / `mongo_note` tools. A `news_vector` Atlas Vector Search index (256-d, cosine, filter on `date`) matches headlines to pillar statements with `$vectorSearch`; embeddings are deterministic hashed bag-of-words so results match the in-memory fallback.
- **Cognee** is the agent's memory, built for the two judging criteria:
  - **Self-improvement.** After each post-mortem, `deriveLesson()` scores each indicator deterministically (+1 broke first, +0.5 broke later, −0.5 never broke on a losing trade); `updateTrust()` moves trust ±0.15 (clamped 0.2–1.5). The lesson goes to Cognee (`add_text` + `cognify`); the next plan recalls it (`search`) and `reweightPillars()` reweights pillars by trust. Gate 2 shows "weight adjusted from X% by what memory learned".
  - **Conflict resolution.** (a) Signal vs pillar, now wired into the monitor loop: when sentiment contradicts a pillar whose quant indicators are INTACT, `resolveSignalVsPillar()` keeps the quant status unless ≥2 independent sources agree and sentiment trust ≥ quant trust, and records a `ResolutionCard` (shown as "Memory check" in the recap and stored in `resolutions`). (b) Lesson vs lesson: scope (team > user > agent), then evidence count, then recency.
  - **Scopes.** `otc-agent-*`, `otc-user-*`, `otc-team-*`; "Share lesson with the team" promotes a lesson.
- **Gemini** does the language and orchestration work: the function-calling agent loop (which tool next, in what order, how to explain it), intake parsing, thesis decomposition into pillars, PM reply parsing fallback and post-mortem prose. All numbers come from deterministic TypeScript; every structured output is Zod-validated, and the post-mortem is rejected if it quotes a number that is not sourced.
- **Monk (judge)**: `callStructured` wrapper, retry-once test, catalog-enum rejection test, number-sourcing guardrail, and the "model cannot book" test in `tests/agent.test.ts`.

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

> Note: in Eli's spec, Scenario A is a 5y payer ("higher for longer") and Scenario B is the 2s10s steepener with the holiday fix. Per the team's decision, the steepener is the hero, and Scenario B is the same steepener on a holiday spot date. Both Done-when timing criteria (break around day 35, no alert before day 30) are applied to the steepener fixture.

## 8. Done when (from the spec), with status
| # | Criterion | Status |
|---|---|---|
| 1 | Scenario A runs end to end from one free-text prompt | ✅ test + HTTP/SSE drive + Playwright run; real Gemini agent verified to Gate 1 |
| 2 | Scenario B hits a validation error and the agent fixes it without PM help | ✅ test (agent calls `validate_ticket → fix_ticket → validate_ticket`) |
| 3 | Every LLM output passes Zod or is retried once, then surfaced | ✅ test |
| 4 | Planted break detected within 2 simulated days of the shock | ✅ day 35 (shock day) |
| 5 | No CRITICAL alert before day 30 | ✅ test (first alert is INFO on day 34) |
| 6 | Unit tests for pricing, DV01, booking validation, rule evaluation | ✅ 42 tests total |
| 7 | Every action in the audit log with actor and rationale | ✅ test |
| 8 | Starts on a clean machine with only a model key | ✅ runs with no keys (scripted fallback); with `GEMINI_API_KEY` it uses Gemini |

Scope changes vs the original plan: **Archil dropped** (LocalCompute is the only compute runner). **xAI Grok replaced by Google Gemini** (`XaiLlm` remains in code but is not the configured provider).

## 9. Remaining work
1. Coder template egress allowlist (documented intent only).
2. Confirm the `news_vector` search index is built in Atlas (created on first connect when permitted; otherwise create it from the definition in `store.ts`).
3. Demo video and submission form.
4. Stretch: Scenario C swaption, Slack webhook, live market data.

## 10. Risks and fallbacks
| Risk | Fallback |
|---|---|
| Gemini slow / 503 / bad JSON | Retries with backoff, then fallback model, then the scripted agent; fallbacks are logged to the audit trail, invisible to the user |
| No Atlas cluster in time, or vector index build lag | `MemoryRepo` has the same interface. Show Atlas in the write-up with the index definition |
| Cognee Cloud key or response shape mismatch | `MockCognee` has the same interface. Trust and conflict logic is deterministic and local, so the prize story holds |
| The Coder workspace can't reach hosts | Run the demo locally with mocks. Coder remains the build environment story |
| Time | Everything passes with fallbacks; real providers are additive |

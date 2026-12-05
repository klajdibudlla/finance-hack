# Tenor

**Your copilot for OTC trades. The trading assistant that never stops watching.**

Tenor turns a rates PM's trade idea, written in plain words, into a booked OTC trade. It then watches the thesis behind the trade every day, alerts the PM when the thesis breaks, unwinds only on the PM's confirmation, writes the post-mortem and learns for the next trade.

- **Live app:** https://finance-hack-black.vercel.app (health: [/api/health](https://finance-hack-black.vercel.app/api/health))
- **Coder:** development, the running app and the thesis monitor worker all ran in the Coder workspace `klajdibudlla/tech-stack-builder-d7c6`; the template is at [coder/template/main.tf](coder/template/main.tf)
- **Demo video:** https://finance-hack-black.vercel.app/demo.mp4
- **Submission write-up:** [SUBMISSION.md](SUBMISSION.md) · **Product spec and status:** [PRD.md](PRD.md)

> Market data is a simulated replay (synthetic SOFR curve and news headlines), and booking goes to a mock OMS. No real trades are placed.

## The problem
OTC derivatives are one of the largest markets in the world: about **$846T notional outstanding** (BIS, June 2025) and about **$21.8T gross market value** (ISDA, H1 2025). OTC interest-rate derivatives alone trade about **$7.9T per day** (BIS Triennial Survey, April 2025). Notional is not money at risk, but it shows how much flows through desks that still run on chat, spreadsheets and memory.

A PM's trade idea starts as free text. Between the idea, the ticket, the booking checks and the monitoring, the *thesis* behind the trade is rarely written down in a way anyone can check. When the market turns, nobody can say which part of the thesis broke, and the lesson is lost with the trade.

## What Tenor does
1. **Intake.** The PM describes an idea in their own words ("2s10s steepener, 100k DV01 a leg, cleared at LCH"). The agent checks memory for lessons from earlier trades.
2. **Ticket.** The agent prices the curve, sizes DV01-neutral legs in round lots, builds the OTC ticket with desk defaults and validates it against booking rules. If validation fails (for example, an effective date on a USNY holiday), it fixes the ticket itself and re-validates.
3. **Gate 1: confirm the ticket.** Nothing is booked until the PM confirms.
4. **Monitoring plan from memory.** The agent breaks the thesis into 2 to 5 falsifiable pillars, each with indicators from a declared data catalog and thresholds with hysteresis. Pillar weights are adjusted by what memory learned from past trades.
5. **Gate 2: approve the plan.** The PM can edit weights and thresholds before approving.
6. **Replay and alerts.** A market replay runs day by day. Deterministic rules evaluate every indicator, news sentiment is scored, thesis health is computed. When pillars break, a CRITICAL alert comes with evidence, P&L and a suggestion (only a suggestion).
7. **Gate 3: decide and unwind.** The PM replies in plain words ("take it off"), then confirms the offsetting unwind.
8. **Post-mortem and lesson.** The post-mortem may only quote numbers the pricer produced. Indicator trust is updated, the lesson is stored in memory and can be shared with the team, and the next trade's plan uses it.

## Architecture
```mermaid
flowchart LR
  PM(["PM"]) <--> UI["Next.js UI<br/>8-step guided flow · alerts · audit drawer"]
  UI <-->|"SSE /api/act, /api/replay"| AG
  subgraph Agent["Agent orchestration (TypeScript)"]
    AG["AgentSession<br/>Gemini function-calling loop"]
    REG["Tool registry<br/>17 tools: market snapshot · price curve · DV01 weights · memory search<br/>build/validate/fix ticket · plan · thesis health · Mongo find/note · post-mortem · lesson"]
    GATES{{"PM gates enforced in code<br/>book · activate plan · unwind"}}
    ORCH["Orchestrator<br/>only path to state"]
    CORE["Deterministic core<br/>SOFR curve · DV01 pricer · rules · booking validation"]
    ZOD["Zod validation<br/>every model output · retry once · number-sourcing guardrail"]
    AUD[("Append-only audit log")]
  end
  subgraph Models["Model fallback chain"]
    G1["gemini-3.5-flash-lite"] --> G2["gemini-flash-lite-latest"] --> SCR["scripted agent"]
  end
  AG --> Models
  AG --> REG --> ORCH
  ORCH --> GATES
  ORCH --> CORE
  ORCH --> ZOD
  ORCH --> AUD
  ORCH --> MDB[("MongoDB Atlas")]
  ORCH --> COG["Cognee memory"]
  subgraph Coder["Coder workspace"]
    APP["Tenor app :3001"]
    MON["Thesis monitor worker"]
  end
  MON -->|"polls /api/session"| APP
```
The model decides *which tool to call next and how to explain it*. The code decides *what is allowed*: there is no tool that books, activates monitoring or unwinds without a PM confirmation in the UI. All numbers come from deterministic TypeScript; the model never does the math.

## How each sponsor is used
- **MongoDB Atlas**: the system of record. Collections for trades, statuses, plans, observations, alerts, notes, lessons, conflict resolutions and an **append-only audit log**. News headlines are matched to pillar statements with **Atlas Vector Search**. The agent can query and annotate the store through its `mongo_find` / `mongo_note` tools. If Atlas is unreachable, the app falls back to an in-memory store and keeps retrying in the background.
- **Cognee**: the agent's memory. After each post-mortem, lessons are added and cognified; the next trade recalls them and **reweights the monitoring plan** (self-improvement). When news contradicts the numbers, a deterministic resolver decides which side wins and records why (**conflict resolution**). Memory is scoped per agent, user and team, and the PM can share a lesson with the team.
- **Coder**: Tenor is built and run in a Coder workspace. Code changes, commits and pushes are made from inside the workspace; the app runs there on port 3001; the **thesis monitor worker** (`npm run monitor`) runs there as a separate long-running process, watching thesis health, alerts and pending gates. The repo includes a **Coder template** ([coder/template/main.tf](coder/template/main.tf)) with a `Tenor` coder_app, a healthcheck on `/api/health`, secrets passed as workspace parameters (never committed) and a `coder_script` for the monitor.
- **Google Gemini**: the function-calling agent loop, intake parsing, thesis decomposition into pillars, PM reply parsing and post-mortem prose. Retries on 429/5xx with backoff, a fallback model, then a scripted agent, so the demo never stalls. Fallbacks are logged to the audit trail.

## Run locally
Requires Node 20+.
```bash
cd app
npm ci
cp ../.env.example .env.local   # optional: everything runs keyless with fallbacks
npm run dev -- -p 3001          # http://localhost:3001
```
Environment variables (names only; put values in `app/.env.local`, which is gitignored):

| Variable | Purpose |
|---|---|
| `LLM_PROVIDER` | `gemini` or `mock` |
| `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Gemini access and model chain |
| `MONGODB_URI`, `MONGODB_DB` | MongoDB Atlas |
| `MEMORY_PROVIDER`, `COGNEE_BASE_URL`, `COGNEE_API_KEY`, `COGNEE_TENANT_ID` | Cognee memory |

Deploy: the Vercel project uses root directory `app` with the Next.js preset; SSE routes run on the Node.js runtime with `maxDuration` set.

## Run on Coder
1. Push the template: `coder templates push tenor -d coder/template` (Docker-based; adapt the `docker_container` resource to your provisioner, e.g. Kubernetes).
2. Create a workspace from it and fill in the optional parameters (Gemini key, Atlas URI, Cognee key, URL and tenant). Coder stores them and the startup script writes `app/.env.local` with `chmod 600`. Leave them empty for the keyless demo.
3. The startup script clones this repo, runs `npm ci` and starts the app on port 3001. It appears as the **Tenor** app in the dashboard, with a healthcheck on `/api/health`.
4. A `coder_script` starts the **thesis monitor** (`npm run monitor`), logging to `/tmp/tenor-monitor.log`. Set `MONITOR_AUTOPLAY=1` to let it advance the replay.

In an existing workspace: `cd app && npm ci && npm run dev -- -p 3001 -H 0.0.0.0`, run `npm run monitor` in a second terminal, then share port 3001 from the dashboard (Ports, then 3001, then Public).

## Tests
```bash
cd app && npm test     # Vitest: 42 tests
```
They cover curve bootstrapping and DV01 weights, booking validation and auto-fix, rule evaluation with hysteresis, the Zod wrapper with retry, Cognee memory (trust updates, conflict resolution), the Gemini client and fallback chain, the agent loop (tool order, the model cannot book or unwind, model fallback), and both demo flows end to end: the auction-supply shock replay and the holiday-date fix.

## Team
Team Bonds & Bratwurst: Klajdi Budlla, Eli Carter, Francesco Grechi, Harry Han

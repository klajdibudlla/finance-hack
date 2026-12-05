# Tenor: your copilot for OTC trades

*The trading assistant that never stops watching.*

Tenor is an AI copilot for a rates PM: describe a trade idea in plain words, and it builds the OTC ticket, books it (mock OMS), turns the thesis into measurable pillars, watches them through a market replay, raises an alert when the thesis breaks, unwinds on your confirmation, writes the post-mortem and learns for next time.

- Live app: https://finance-hack-black.vercel.app
- Code: https://github.com/klajdibudlla/finance-hack
- Coder: development, the running app and the thesis monitor worker all ran in the Coder workspace; template at `coder/template/main.tf`
- Demo video: https://finance-hack-black.vercel.app/demo.mp4
- Health (providers): https://finance-hack-black.vercel.app/api/health

## Problem
OTC trade ideas start as free text and die in spreadsheets. Between the idea, the ticket, the booking checks and the monitoring, the thesis behind the trade is rarely written down in a way anyone can check. When the market turns, nobody can say which part of the thesis broke, and the lesson is lost.

## How it works
1. **Describe the idea** in free text. A Gemini agent calls tools to price the curve, size DV01-neutral legs, build the ticket and validate it against booking rules. If the ticket fails (e.g. the effective date lands on a holiday) the agent fixes it itself and re-validates.
2. **Gate 1, you confirm the ticket.** Only then is it booked.
3. **Gate 2, you approve the monitoring plan**: 2-5 falsifiable pillars, each with indicators from a declared data catalog and thresholds with hysteresis. You can edit weights and thresholds.
4. **Monitor.** A market replay streams day by day; deterministic rules evaluate every indicator, news sentiment is scored, thesis health is computed.
5. **Gate 3, you decide on the alert** in plain words ("take it off"). The suggestion is only a suggestion.
6. **Unwind and post-mortem.** You confirm the offset; the post-mortem may only quote numbers the pricer produced.
7. **Lessons.** Indicator trust is updated and stored in memory; the next plan is reweighted by what it learned.

The model chooses which tool to call next; the code decides what is allowed. There is no tool that books or unwinds without a PM gate, and all math is deterministic TypeScript (tested).

## Sponsor tools
- **Google Gemini**: the function-calling agent loop (17 tools), intake parsing, thesis decomposition, post-mortem prose. gemini-3.5-flash-lite with fallback to gemini-flash-lite-latest, then a scripted agent, so the demo never stalls. Every output is Zod-validated.
- **MongoDB Atlas**: system of record for trades, statuses, plans, observations, alerts, notes, lessons, conflict resolutions and an append-only audit log; news headlines matched to pillars with Atlas Vector Search. The agent can query it via tools.
- **Cognee**: the agent's memory. Lessons from each post-mortem are added and cognified; the next trade recalls them and reweights pillars (self-improvement). When news contradicts the numbers, a deterministic resolver decides which side wins and records why (conflict resolution). Agent, user and team scopes; lessons can be shared with the team.
- **Coder**: Tenor is built, committed and run from a Coder workspace; the app runs there on port 3001 and the thesis monitor worker (`npm run monitor`) runs there as its own process. The repo ships a Coder template (`coder/template/main.tf`) with a Tenor coder_app, a /api/health healthcheck, secrets as workspace parameters and a monitor coder_script.

## Architecture
Next.js App Router (TypeScript) with SSE routes: /api/act streams the agent's steps and the final state for every PM action; /api/replay streams the replay. The Orchestrator is the only path to state and owns the 3 gates. Each provider sits behind an interface with a fallback (scripted agent, in-memory repo, mock memory). See PRD.md for the diagram, data model and status.

## Demo script (5 min)
1. Click the "2s10s steepener" example and Send idea. The replay is labelled "Market replay: auction-supply shock". Watch the activity: checks memory, builds the ticket, validates. Confirm & book.
2. Review the 3 pillars (supply, front-end cuts, term premium). Approve plan.
3. Run replay: quiet until day 34, then on day 35 a 10y auction stops through and fiscal-worry headlines turn: two pillars break, a CRITICAL alert fires.
4. Type "take it off", confirm the unwind, read the post-mortem and what it learned (trust up for auction tails, down for 2s10s level).
5. New trade: the plan weights now reflect the lesson. Try the "Dec 23 holiday variant": the agent fixes the holiday date itself.
6. Open the Audit log: every step with actor and rationale.

Market data is a simulated replay (synthetic curve and news); the booking system is a mock.

## Team
Team Bonds & Bratwurst: Klajdi Budlla, Eli Carter, Francesco Grechi, Harry Han

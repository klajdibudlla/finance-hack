# finance-hack: OTC Trading Assistant (SIMULATED)

tokens& Agentic Finance Hack, NYC, Dec 5 2026. An agent that books, monitors and unwinds OTC rates trades,
with a PM confirmation gate in front of every state change. See [PRD.md](PRD.md).

```bash
make test    # Vitest: pricing, DV01 weights, booking validation, rules, LLM wrapper, memory, Scenario A + B end to end
make demo    # http://localhost:3000, runs with no keys (all providers mocked)
```

Copy `app/.env.example` to `app/.env.local` to switch on xAI, MongoDB Atlas, Cognee Cloud, Archil.
Everything is simulated: no real broker, OMS or money.

## Deploy to Vercel
Project root directory: `app` (Next.js preset). Set the env vars from `app/.env.example` in the Vercel dashboard
(secrets such as `MONGODB_URI` and `COGNEE_API_KEY` are never committed). Without `MONGODB_URI` the app uses an
in-process store, which on serverless only lasts for a warm instance, so set Atlas for a stable demo.

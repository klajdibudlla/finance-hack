# Tenor: your copilot for OTC trades

tokens& Agentic Finance Hack, NYC, Dec 5 2026. An agent that books, monitors and unwinds OTC rates trades,
with a PM confirmation gate in front of every state change. See [PRD.md](PRD.md).

```bash
make test    # Vitest: pricing, DV01 weights, booking validation, rules, LLM wrapper, memory, Scenario A + B end to end
make demo    # http://localhost:3000, runs with no keys (all providers mocked)
```

Copy `app/.env.example` to `app/.env.local` to switch on Gemini, MongoDB Atlas and Cognee Cloud.
Everything is simulated: no real broker, OMS or money.

## Deploy to Vercel
Project root directory: `app` (Next.js preset). Set the env vars from `app/.env.example` in the Vercel dashboard
(secrets such as `MONGODB_URI` and `COGNEE_API_KEY` are never committed). Without `MONGODB_URI` the app uses an
in-process store, which on serverless only lasts for a warm instance, so set Atlas for a stable demo.

## Run on Coder
Tenor is built and run in a Coder workspace. To get your own:

1. Push the template: `coder templates push tenor -d coder/template` (Docker-based; adapt the `docker_container` resource to your provisioner, e.g. Kubernetes).
2. Create a workspace from it. Fill in the optional parameters (Gemini key, Atlas URI, Cognee key/URL/tenant). They are stored by Coder and written to `app/.env.local` with `chmod 600`; nothing secret is committed. Leave them empty for the keyless scripted demo.
3. The startup script clones this repo, runs `npm ci` and starts the app on port 3001. It appears as the **Tenor** app in the dashboard, with a healthcheck on `/api/health`.
4. A `coder_script` starts the **thesis monitor** worker (`npm run monitor`), which watches thesis health, pillar status, alerts and pending PM gates and logs to `/tmp/tenor-monitor.log`. Set `MONITOR_AUTOPLAY=1` to let it advance the market replay.

In an existing workspace: `cd app && npm ci && npm run dev -- -p 3001 -H 0.0.0.0`, then `npm run monitor` in a second terminal, and share port 3001 from the dashboard (Ports, then 3001, then Public).

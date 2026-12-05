"use client";
import { useCallback, useEffect, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Snap = any;
const PROMPT = "Put on a 2s10s steepener, 100k DV01, cleared at LCH. Thesis: term premium rebuilds as Treasury supply stays heavy and the Fed cuts the front end.";
const fmt = (n?: number) => (n === undefined || n === null ? "-" : n.toLocaleString("en-US", { maximumFractionDigits: 0 }));
const money = (n?: number) => (n === undefined ? "-" : `${n < 0 ? "−" : ""}$${fmt(Math.abs(n))}`);
const hue = (s: string) => (s === "BROKEN" ? "#dc2626" : s === "WEAKENING" ? "#b45309" : "#047857");
const short = (id: string) => id.replace(/^P\d-/, "");

function Ring({ status }: { status: string }) {
  const pct = status === "BROKEN" ? 0.1 : status === "WEAKENING" ? 0.5 : 1;
  const c = 2 * Math.PI * 19;
  return (
    <svg width="48" height="48" viewBox="0 0 48 48" aria-label={status}>
      <circle cx="24" cy="24" r="19" stroke="rgba(15,23,42,.08)" strokeWidth="5" fill="none" />
      <circle className="ring-arc" cx="24" cy="24" r="19" stroke={hue(status)} strokeWidth="5" fill="none" strokeLinecap="round" strokeDasharray={`${c * pct} ${c}`} transform="rotate(-90 24 24)" style={{ filter: `drop-shadow(0 1px 4px ${hue(status)}55)` }} />
    </svg>
  );
}

export default function Page() {
  const [s, setS] = useState<Snap>(null);
  const [text, setText] = useState(PROMPT);
  const [scn, setScn] = useState<"A" | "B">("A");
  const [reply, setReply] = useState("take it off");
  const [err, setErr] = useState<string | null>(null);
  const [audit, setAudit] = useState(false);
  const [running, setRunning] = useState(false);
  const refresh = useCallback(async () => setS(await (await fetch("/api/session")).json()), []);
  useEffect(() => { refresh(); }, [refresh]);

  const act = async (body: unknown) => {
    setErr(null);
    const r = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (j.error) setErr(typeof j.error === "string" ? j.error : JSON.stringify(j.error));
    else { setS(j); if (j.result?.kind === "clarify") setErr(`The agent needs one thing first: ${j.result.question}`); }
  };
  const replay = () => {
    setRunning(true);
    const es = new EventSource("/api/replay?ms=300");
    es.addEventListener("tick", () => refresh());
    es.addEventListener("done", () => { es.close(); setRunning(false); refresh(); });
    es.onerror = () => { es.close(); setRunning(false); };
  };

  const pending = s?.pending;
  const ticket = pending?.kind === "CONFIRM_TICKET" ? pending.payload : s?.trade?.ticket;
  const pillars = s?.plan?.pillars ?? (pending?.kind === "APPROVE_PLAN" ? pending.payload.plan.pillars : []);
  const lastAlert = s?.alerts?.[s.alerts.length - 1];
  const health = s?.monitor?.health;
  const hc = health === undefined ? "var(--ink-3)" : health < 40 ? "var(--bad)" : health < 70 ? "var(--warn)" : "var(--ok)";
  const trade = s?.trade;
  const ended = trade?.status === "TERMINATED";

  return (
    <>
      <div className="backdrop" aria-hidden>
        <div className="orb o1" /><div className="orb o2" /><div className="orb o3" /><div className="orb o4" />
      </div>

      <main className="stage">
        <header className="bar glass">
          <span className="brand">OTC Trading Assistant</span>
          <span className="pill sim">SIMULATED</span>
          <span className="stats">
            <span>day <b>{s?.day ?? 0}</b></span>
            <span>health <b>{health ?? "-"}</b></span>
            {s && Object.entries(s.providers).map(([k, v]: any) => {
              const live = !/^(mock|in-memory|local)/.test(v);
              return <span key={k} className={`prov ${live ? "live" : "mock"}`} title={String(v)}><i />{k} {live ? "live" : "mock"}</span>;
            })}
            {s?.llmServed?.length ? <span title="Model that served the latest LLM call">last call: <b>{s.llmServed[s.llmServed.length - 1].label}</b></span> : null}
          </span>
          <span className="spacer" />
          <button className="ghost" onClick={() => setAudit(true)}>Audit log · {s?.audit?.length ?? 0}</button>
          <button className="ghost" onClick={() => act({ action: "newTrade" })}>New trade (keep memory)</button>
        </header>

        <div className="panes">
          <section className="pane glass pane-main">
            <div className="col">
              <div className="sec">
                <h2>Intake</h2>
                <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
                <div className="row" style={{ marginTop: 12 }}>
                  <div className="seg" role="tablist" aria-label="Scenario">
                    <button className={scn === "A" ? "on" : ""} onClick={() => setScn("A")}>Scenario A</button>
                    <button className={scn === "B" ? "on" : ""} onClick={() => setScn("B")}>Scenario B · Dec 23</button>
                  </div>
                  <button className="primary" onClick={() => act(scn === "A" ? { action: "intake", text } : { action: "intake", text, tradeDate: "2026-12-23" })}>
                    {scn === "A" ? "Send (Scenario A)" : "Send as Dec 23 (Scenario B)"}
                  </button>
                </div>
                {err && <div className="err">{err}</div>}
              </div>

              <div className="sec">
                <h2>Ticket {trade ? <span className="tag">{trade.tradeId} <span className={`status ${trade.status}`}>{trade.status}</span></span> : pending?.kind === "CONFIRM_TICKET" ? <span className="tag">preview</span> : null}</h2>
                {ticket ? (
                  <>
                    <div className="legs">
                      {ticket.legs.map((l: any) => (
                        <div className="leg" key={l.legId}>
                          <span className={`dir ${l.payReceive === "PAY_FIXED" ? "pay" : "rec"}`}>{l.payReceive === "PAY_FIXED" ? "PAY" : "RECEIVE"}</span>
                          <div>
                            <div className="main">{l.tenorYears}y SOFR · {l.fixedRate}%</div>
                            <div className="meta">effective {l.effective} · {l.calendar}</div>
                          </div>
                          <div className="num">${fmt(l.notional)}<small>DV01 {fmt(l.dv01)}</small></div>
                        </div>
                      ))}
                    </div>
                    <div className="muted" style={{ marginTop: 8 }}>Defaults: {ticket.defaultsApplied.join(" · ")}</div>
                  </>
                ) : <div className="empty">Send the PM prompt to build a ticket.</div>}
              </div>
            </div>

            <div className="col">
              <div className="sec">
                <h2>Thesis pillars</h2>
                {pillars.length ? (
                  <>
                    <div className="health">
                      <span className="big" style={{ color: hc }}>{health ?? "-"}</span>
                      <span className="muted">thesis health</span>
                      <span className="spacer" />
                      {s?.plan && !ended && <button className="primary" disabled={running || !!pending} onClick={replay} style={{ opacity: running || pending ? .5 : 1 }}>{running ? "Replaying…" : "Run replay"}</button>}
                    </div>
                    <div className="pillars" style={{ marginTop: 12 }}>
                      {pillars.map((p: any, i: number) => {
                        const st = s?.monitor?.pillars?.[p.pillarId] ?? "INTACT";
                        return (
                          <div className="pillar" key={p.pillarId} style={{ animationDelay: `${i * 70}ms` }}>
                            <Ring status={st} />
                            <div>
                              <div className="name">{short(p.pillarId)}</div>
                              <div className="st" style={{ color: st === "INTACT" ? undefined : hue(st) }}>{st.toLowerCase()}</div>
                            </div>
                            <div className="w">{Math.round(p.weight * 100)}%</div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : <div className="empty">Pillars appear once the ticket is booked.</div>}
              </div>

              {s?.postMortem && (
                <div className="sec" style={{ animation: "rise .6s var(--ease) both" }}>
                  <h2>Post-mortem</h2>
                  <div className="postmortem">{s.postMortem}</div>
                </div>
              )}
            </div>
          </section>

          <aside className="pane glass">
            <div className="sec">
              <h2>Alerts</h2>
              {s?.alerts?.length ? (
                <div className="timeline">
                  {[...s.alerts].reverse().map((a: any) => (
                    <div key={a.alertId} className={`ev ${a.severity}`}>
                      <div className="head"><span className="sev">{a.severity}</span><span className="muted">day {a.day} · {a.date}</span></div>
                      <div className="msg">{a.message}</div>
                      {a.evidence.map((e: any, i: number) => (
                        <div key={i} className="evid">· {e.text} {e.url && <a href={e.url} target="_blank" rel="noreferrer">{e.source}</a>}</div>
                      ))}
                      <div className="muted" style={{ marginTop: 3 }}>P&amp;L {money(a.pnlUsd)} · DV01 {fmt(a.dv01)} · health {a.healthScore} · suggestion: {a.suggestedAction}</div>
                    </div>
                  ))}
                </div>
              ) : <div className="empty">Quiet. Alerts will flow in here during replay.</div>}
            </div>

            <div className="sec">
              <h2>Memory <span className="tag">Cognee</span></h2>
              <div className="trust">
                {s && Object.keys(s.trust).length ? Object.entries(s.trust).map(([k, v]: any) => (
                  <span key={k} className={`chip ${v > 1 ? "up" : v < 1 ? "down" : ""}`}>{k.replace(/^sentiment:/, "news: ").replace(/_/g, " ").toLowerCase()} {v > 1 ? "▲" : v < 1 ? "▼" : ""} {v}</span>
                )) : <span className="empty">No lessons yet. Trust updates after the first post-mortem.</span>}
              </div>
              {s?.lessons?.map((l: any) => (
                <div key={l.lessonId} className="note">
                  <div className="k">{l.scope} lesson · {l.lessonId}</div>
                  {l.text}
                  {l.scope !== "team" && <div style={{ marginTop: 6 }}><button className="small" onClick={() => act({ action: "promoteLesson", lessonId: l.lessonId })}>Promote to team</button></div>}
                </div>
              ))}
              {s?.cards?.map((c: any) => (
                <div key={c.cardId} className="note conflict">
                  <div className="k">Conflict resolved · {c.kind.replace(/_/g, " ").toLowerCase()}</div>
                  <div>{c.decision}</div>
                  <div className="muted">{c.sides[0].label} vs {c.sides[1].label}. {c.rationale}</div>
                </div>
              ))}
            </div>
          </aside>
        </div>
      </main>

      {pending && <div className="scrim" />}
      {pending && (
        <div className="sheet glass" key={pending.gateId} role="dialog" aria-label={pending.kind}>
          <div className="grab" />
          {pending.kind === "CONFIRM_TICKET" && (<>
            <div className="step">Gate 1 of 3</div><div className="t">Confirm ticket</div>
            <p className="sub">The agent will book this package in the mock OMS and fix any validation errors it can on its own.</p>
            <button className="primary" onClick={() => act({ action: "confirmTicket", gateId: pending.gateId })}>Confirm &amp; book</button></>)}
          {pending.kind === "APPROVE_PLAN" && (<>
            <div className="step">Gate 2 of 3</div><div className="t">Approve monitoring plan</div>
            <p className="sub">Pillar weights after learned trust: {pending.payload.weightChanges.map((c: any) => `${Math.round(c.before * 100)}→${Math.round(c.after * 100)}%`).join("  ·  ")}</p>
            {pending.payload.plan.missingSeries.map((m: string) => <p key={m} className="muted" style={{ marginTop: -8 }}>⚠ {m}</p>)}
            <button className="primary" onClick={() => act({ action: "approvePlan", gateId: pending.gateId })}>Approve plan</button></>)}
          {pending.kind === "DECIDE_ALERT" && (<>
            <div className="step">Gate 3 of 3</div><div className="t">{lastAlert?.severity} alert, your call</div>
            <p className="sub">Agent suggestion: {pending.payload.suggestedAction}. Reply in plain words, e.g. “take it off”, “hold”, “cut half”.</p>
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <input value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === "Enter" && act({ action: "decideAlert", gateId: pending.gateId, reply })} />
              <button className="primary" onClick={() => act({ action: "decideAlert", gateId: pending.gateId, reply })}>Send</button>
            </div></>)}
          {pending.kind === "CONFIRM_UNWIND" && (<>
            <div className="step">Confirm</div><div className="t">Unwind with an offsetting trade</div>
            <p className="sub">Realized P&amp;L estimate {money(pending.payload.realizedPnlEstimate)}</p>
            <button className="primary" onClick={() => act({ action: "confirmUnwind", gateId: pending.gateId })}>Confirm unwind</button></>)}
        </div>
      )}

      {audit && (
        <>
          <div className="drawer-scrim" onClick={() => setAudit(false)} />
          <aside className="drawer glass">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>Audit log <span className="tag">append-only</span></h2>
              <button className="ghost" onClick={() => setAudit(false)}>Close</button>
            </div>
            {s?.audit?.map((a: any, i: number) => (
              <div className="au" key={i}>
                <span className="ts">{a.ts.slice(11, 19)}</span>
                <div>
                  <span className="a">{a.action}</span><span className={`actor ${a.actor}`}>{a.actor}</span>
                  <div className="r">{a.rationale}</div>
                  {a.promptHash && <div className="h">prompt {a.promptHash}</div>}
                </div>
              </div>
            ))}
          </aside>
        </>
      )}
    </>
  );
}

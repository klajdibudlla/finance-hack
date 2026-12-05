"use client";
import { useCallback, useEffect, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Snap = any;
const PROMPT = "Put on a 2s10s steepener, 100k DV01, cleared at LCH. Thesis: term premium rebuilds as Treasury supply stays heavy and the Fed cuts the front end.";
const fmt = (n?: number) => (n === undefined ? "-" : n.toLocaleString("en-US", { maximumFractionDigits: 0 }));
const color = (s: string) => (s === "BROKEN" ? "var(--bad)" : s === "WEAKENING" ? "var(--warn)" : "var(--ok)");

function Ring({ label, status, weight }: { label: string; status: string; weight: number }) {
  const pct = status === "BROKEN" ? 0.08 : status === "WEAKENING" ? 0.5 : 1;
  const c = 2 * Math.PI * 30;
  return (
    <div style={{ textAlign: "center", width: 110 }}>
      <svg width="76" height="76" viewBox="0 0 76 76">
        <circle cx="38" cy="38" r="30" stroke="rgba(255,255,255,.15)" strokeWidth="8" fill="none" />
        <circle cx="38" cy="38" r="30" stroke={color(status)} strokeWidth="8" fill="none" strokeDasharray={`${c * pct} ${c}`} transform="rotate(-90 38 38)" strokeLinecap="round" />
      </svg>
      <div style={{ fontSize: 12, fontWeight: 700 }}>{label}</div>
      <div className="muted">{status} · w {weight}</div>
    </div>
  );
}

export default function Page() {
  const [s, setS] = useState<Snap>(null);
  const [text, setText] = useState(PROMPT);
  const [reply, setReply] = useState("take it off");
  const [err, setErr] = useState<string | null>(null);
  const [audit, setAudit] = useState(false);
  const refresh = useCallback(async () => setS(await (await fetch("/api/session")).json()), []);
  useEffect(() => { refresh(); }, [refresh]);
  const act = async (body: unknown) => {
    setErr(null);
    const r = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (j.error) setErr(typeof j.error === "string" ? j.error : JSON.stringify(j.error));
    setS(j.error ? s : j);
  };
  const replay = () => {
    const es = new EventSource("/api/replay?ms=300");
    es.addEventListener("tick", () => refresh());
    es.addEventListener("done", () => { es.close(); refresh(); });
  };
  const pending = s?.pending;
  const ticket = pending?.kind === "CONFIRM_TICKET" ? pending.payload : s?.trade?.ticket;
  const lastAlert = s?.alerts?.[s.alerts.length - 1];

  return (
    <main className="grid">
      <header className="glass top">
        <strong>OTC Trading Assistant</strong>
        <span className="pill sim">SIMULATED</span>
        <span className="muted">day {s?.day ?? 0} · health {s?.monitor?.health ?? "-"} · providers {s ? Object.entries(s.providers).map(([k, v]) => `${k}:${v}`).join(" ") : ""}</span>
        <span style={{ flex: 1 }} />
        <button onClick={() => setAudit(true)}>Audit log ({s?.audit?.length ?? 0})</button>
        <button onClick={() => act({ action: "newTrade" })}>New trade (keep memory)</button>
      </header>

      <section className="glass col">
        <h3 style={{ margin: 0 }}>Intake</h3>
        <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
        <div style={{ display: "flex", gap: 8 }}>
          <button className="primary" onClick={() => act({ action: "intake", text })}>Send (Scenario A)</button>
          <button onClick={() => act({ action: "intake", text, tradeDate: "2026-12-23" })}>Send as Dec 23 (Scenario B)</button>
        </div>
        {err && <div className="glass sev-CRITICAL">{err}</div>}
        <h3 style={{ margin: "8px 0 0" }}>Memory (Cognee)</h3>
        <div className="muted">Trust: {s && Object.entries(s.trust).map(([k, v]) => `${k} ${v}`).join(" · ") || "none yet"}</div>
        {s?.lessons?.map((l: any) => (
          <div key={l.lessonId} className="glass" style={{ padding: 10 }}>
            <div className="muted">{l.scope} · {l.lessonId}</div>{l.text}
            {l.scope !== "team" && <div><button onClick={() => act({ action: "promoteLesson", lessonId: l.lessonId })}>Promote to team</button></div>}
          </div>
        ))}
        {s?.cards?.map((c: any) => (
          <div key={c.cardId} className="glass sev-WARN" style={{ padding: 10 }}>
            <strong>Conflict resolved · {c.kind}</strong>
            <div className="muted">{c.sides[0].label} vs {c.sides[1].label}</div>
            <div>{c.decision}</div><div className="muted">{c.rationale}</div>
          </div>
        ))}
      </section>

      <section className="glass col">
        <h3 style={{ margin: 0 }}>Ticket {s?.trade ? `· ${s.trade.tradeId} ${s.trade.status}` : pending?.kind === "CONFIRM_TICKET" ? "· preview" : ""}</h3>
        {ticket ? (
          <>
            <table><tbody>
              {ticket.legs.map((l: any) => (
                <tr key={l.legId}><td>{l.legId}</td><td>{l.payReceive}</td><td>{l.tenorYears}y</td><td>${fmt(l.notional)}</td><td>DV01 {fmt(l.dv01)}</td><td>{l.fixedRate}%</td><td>eff {l.effective}</td></tr>
              ))}
            </tbody></table>
            <div className="muted">Defaults: {ticket.defaultsApplied.join(" · ")}</div>
          </>
        ) : <div className="muted">Send the PM prompt to build a ticket.</div>}
        <h3 style={{ margin: "8px 0 0" }}>Thesis pillars</h3>
        <div className="rings">
          {(s?.plan?.pillars ?? (pending?.kind === "APPROVE_PLAN" ? pending.payload.plan.pillars : [])).map((p: any) => (
            <Ring key={p.pillarId} label={p.pillarId} status={s?.monitor?.pillars?.[p.pillarId] ?? "INTACT"} weight={p.weight} />
          ))}
        </div>
        {s?.plan && !pending && s.trade?.status !== "TERMINATED" && <button className="primary" onClick={replay}>Run replay</button>}
        {s?.postMortem && <div className="glass"><strong>Post-mortem</strong><p>{s.postMortem}</p></div>}
      </section>

      <section className="glass col">
        <h3 style={{ margin: 0 }}>Alerts</h3>
        {[...(s?.alerts ?? [])].reverse().map((a: any) => (
          <div key={a.alertId} className={`glass sev-${a.severity}`} style={{ padding: 10 }}>
            <strong>{a.severity}</strong> <span className="muted">day {a.day} · {a.date}</span>
            <div>{a.message}</div>
            {a.evidence.map((e: any, i: number) => <div key={i} className="muted">• {e.text} {e.url && <a href={e.url} style={{ color: "#93c5fd" }}>{e.source}</a>}</div>)}
            <div className="muted">P&L ${fmt(a.pnlUsd)} · DV01 {fmt(a.dv01)} · health {a.healthScore} · suggestion: {a.suggestedAction}</div>
          </div>
        ))}
      </section>

      {pending && (
        <div className="glass sheet">
          {pending.kind === "CONFIRM_TICKET" && (<><strong>Gate 1 · Confirm ticket</strong><p className="muted">The agent will book this package in the mock OMS and fix validation errors it can.</p><button className="primary" onClick={() => act({ action: "confirmTicket", gateId: pending.gateId })}>Confirm & book</button></>)}
          {pending.kind === "APPROVE_PLAN" && (<><strong>Gate 2 · Approve monitoring plan</strong>
            <p className="muted">Weights adjusted by learned trust: {pending.payload.weightChanges.map((c: any) => `${c.before}→${c.after}`).join(", ")}</p>
            {pending.payload.plan.missingSeries.map((m: string) => <p key={m} className="muted">⚠ {m}</p>)}
            <button className="primary" onClick={() => act({ action: "approvePlan", gateId: pending.gateId })}>Approve plan</button></>)}
          {pending.kind === "DECIDE_ALERT" && (<><strong>Gate 3 · {lastAlert?.severity} alert, your call</strong><p className="muted">Suggestion: {pending.payload.suggestedAction}</p>
            <input value={reply} onChange={(e) => setReply(e.target.value)} /><p /><button className="primary" onClick={() => act({ action: "decideAlert", gateId: pending.gateId, reply })}>Send</button></>)}
          {pending.kind === "CONFIRM_UNWIND" && (<><strong>Confirm unwind · offsetting trade</strong><p className="muted">Realized P&L estimate ${fmt(pending.payload.realizedPnlEstimate)}</p><button className="primary" onClick={() => act({ action: "confirmUnwind", gateId: pending.gateId })}>Confirm unwind</button></>)}
        </div>
      )}

      {audit && (
        <aside className="glass drawer">
          <button onClick={() => setAudit(false)}>Close</button>
          <h3>Audit log (append-only)</h3>
          <table><tbody>{s?.audit?.map((a: any, i: number) => (<tr key={i}><td>{a.ts.slice(11, 19)}</td><td>{a.actor}</td><td>{a.action}</td><td>{a.rationale}</td><td>{a.promptHash ?? ""}</td></tr>))}</tbody></table>
        </aside>
      )}
    </main>
  );
}

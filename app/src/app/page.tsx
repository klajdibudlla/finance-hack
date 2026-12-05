"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

function Md({ children }: { children: string }) { return <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm]}>{children}</ReactMarkdown></div>; }

/* ---------- types (loose: server owns validation) ---------- */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Trace = { id: number; kind: string; title: string; args?: string; result?: string; status: "pending" | "running" | "done" | "failed"; ms?: number; model?: string; fallbackFrom?: string[] };
type Snap = {
  day: number; totalDays: number; pending: { gateId: string; kind: string; payload: Json } | null; trade: Json | null; plan: Json | null; monitor: Json | null;
  alerts: Json[]; postMortem: string | null; lessons: Json[]; trust: Record<string, number>; cards: Json[]; trace: Trace[]; busy: boolean;
  series: { day: number; spread: number | null }[]; entrySpread: number | null; stopBp: number | null; audit: Json[]; shockDay: number;
};

const IDEA_A = "I think the 2s10s curve steepens over the next 6 weeks: front-end yields fall on Fed cuts while heavy Treasury supply keeps the long end up. Put on a DV01-neutral steepener, 100k DV01 a leg, cleared at LCH.";
const IDEA_B = "Same 2s10s steepener, DV01-neutral at 100k a leg, cleared at LCH, but I want it effective on 23 Dec.";
const CHIPS = [
  { label: "2s10s steepener", text: IDEA_A, date: "2026-12-07" },
  { label: "Dec 23 holiday variant", text: IDEA_B, date: "2026-12-23" },
];
const STEPS: [string, boolean][] = [["Describe idea", false], ["Review ticket", true], ["Book", false], ["Approve plan", true], ["Monitor", false], ["Decide on alert", true], ["Unwind & post-mortem", false], ["Lessons", false]];

/* ---------- plain-language trace ---------- */
const PLAIN: Record<string, string> = {
  get_market_snapshot: "Read today's curve and the 2s10s spread", search_memory: "Checked memory for lessons from earlier trades",
  compute_dv01_weights: "Sized the two legs so they are DV01-neutral", build_ticket: "Built the trade ticket with desk defaults",
  validate_ticket: "Checked the ticket against booking rules", fix_ticket: "Fixed the booking issue and re-checked",
  request_pm_confirmation_to_book: "Asked you to confirm the ticket", build_monitoring_plan: "Drafted the thesis and monitoring plan",
  request_pm_plan_approval: "Asked you to approve the monitoring plan", evaluate_thesis_health: "Checked thesis health against the plan",
  mongo_find: "Looked up saved records", mongo_note: "Saved a note to the trade file", write_audit: "Logged the reasoning to the audit trail",
  request_unwind_confirmation: "Asked you to confirm the unwind", write_post_mortem: "Wrote the post-mortem", write_lesson: "Recorded what it learned for next time",
};
function plain(t: Trace): string {
  if (t.kind === "user") return ({ pm_idea: "You described a trade idea", pm_confirm_ticket: "You confirmed the ticket", pm_approve_plan: "You approved the plan", pm_reply: "You replied to the alert", pm_confirm_unwind: "You confirmed the unwind", alert: "An alert needs your decision" } as Record<string, string>)[t.title.replace(/^event: /, "")] ?? "You acted";
  if (t.kind === "model") return t.status === "running" ? "Working out the next step…" : "";
  if (t.title === "price_curve") { const m = /(\d+)/.exec(t.args ?? ""); return m ? `Priced the ${m[1]}y swap off the curve` : "Priced a swap off the curve"; }
  if (t.status === "failed") return t.kind === "tool" ? `${PLAIN[t.title] ?? "A step"} – not allowed or not possible, adjusting` : t.title;
  return PLAIN[t.title] ?? t.title.replace(/_/g, " ");
}

type Row = { t: Trace; text: string; state: "failed" | "corrected" | "other" };
function traceRows(trace: Trace[]): Row[] {
  const rows: Row[] = [];
  trace.forEach((t, i) => {
    const text = plain(t);
    if (!text) return;
    const corrected = t.status === "failed" && t.kind === "tool" && trace.slice(i + 1).some((x) => x.kind === "tool" && x.title === t.title && x.status === "done");
    const row: Row = { t, text: corrected ? `${PLAIN[t.title] ?? "A step"} – auto-corrected after a validation check` : text, state: corrected ? "corrected" : t.status === "failed" ? "failed" : "other" };
    const prev = rows[rows.length - 1];
    if (prev && prev.text === row.text && prev.state === row.state && prev.t.kind === t.kind && prev.t.status === t.status) return;
    rows.push(row);
  });
  return rows;
}

/* ---------- format ---------- */
const fmt = (n: number | null | undefined, d = 1) => (n === null || n === undefined || Number.isNaN(n) ? "–" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const money = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `${n < 0 ? "−" : ""}$${Math.abs(Math.round(n)).toLocaleString("en-US")}`);
const pct = (x: number) => `${fmt(x * 100, 0)}%`;

function Spin() { return <span className="spin" aria-hidden />; }
function Btn({ children, busy, busyLabel, onClick, primary, disabled, small, quiet, title }: { children: React.ReactNode; title?: string; busy?: boolean; busyLabel?: string; onClick: () => void; primary?: boolean; disabled?: boolean; small?: boolean; quiet?: boolean }) {
  return (
    <button className={`btn${primary ? " primary" : ""}${small ? " sm" : ""}${quiet ? " quiet" : ""}`} disabled={disabled || busy} onClick={onClick} aria-busy={busy} title={title}>
      {busy && <Spin />}{busy ? busyLabel ?? children : children}
    </button>
  );
}

/* ---------- SSE over fetch ---------- */
async function sse(url: string, init: RequestInit | undefined, on: (ev: string, data: Json) => void) {
  const res = await fetch(url, init);
  if (!res.ok || !res.body) throw new Error(`Request failed (${res.status})`);
  const rd = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
      if (ev && data) on(ev, JSON.parse(data));
    }
  }
}

export default function Page() {
  const [snap, setSnap] = useState<Snap | null>(null);
  const [trace, setTrace] = useState<Trace[]>([]);
  const [busy, setBusy] = useState<string | null>(null); // action key currently running
  const [err, setErr] = useState<{ msg: string; retry: () => void } | null>(null);
  const [idea, setIdea] = useState(IDEA_A);
  const [date, setDate] = useState("2026-12-07");
  const [reply, setReply] = useState("");
  const [audit, setAudit] = useState(false);
  const [draft, setDraft] = useState<Json | null>(null);
  const [edited, setEdited] = useState(false);
  const [comment, setComment] = useState("");
  const traceRef = useRef<Trace[]>([]);

  const pushTrace = useCallback((e: Trace) => {
    const next = [...traceRef.current]; const i = next.findIndex((x) => x.id === e.id);
    if (i >= 0) next[i] = e; else next.push(e);
    traceRef.current = next; setTrace(next);
  }, []);
  const takeSnap = useCallback((s: Snap) => { setSnap(s); traceRef.current = s.trace; setTrace(s.trace); }, []);

  useEffect(() => { fetch("/api/session").then((r) => r.json()).then(takeSnap).catch((e) => setErr({ msg: String(e.message ?? e), retry: () => location.reload() })); }, [takeSnap]);

  // editable copy of the proposed plan (Gate 2)
  const gate = snap?.pending ?? null;
  const ticket: Json | null = snap?.trade?.ticket ?? (gate?.kind === "CONFIRM_TICKET" ? gate.payload : null);
  const gateId = gate?.gateId;
  useEffect(() => { if (gate?.kind === "APPROVE_PLAN") { setDraft(JSON.parse(JSON.stringify(gate.payload.plan))); setEdited(false); } else setDraft(null); }, [gateId]); // eslint-disable-line react-hooks/exhaustive-deps

  // toast when a trade transitions into BOOKED
  const [toast, setToast] = useState<string | null>(null);
  const prevStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const tr = snap?.trade;
    if (tr?.status === "BOOKED" && prevStatus.current !== undefined && prevStatus.current !== "BOOKED") {
      const tenors = (tr.ticket?.legs ?? []).map((l: Json) => l.tenorYears).sort((x: number, y: number) => x - y);
      const what = tr.ticket?.template === "CURVE_TRADE" && tenors.length === 2 ? `${tenors[0]}s${tenors[1]}s ${String(tr.ticket.direction).toLowerCase()}` : String(tr.ticket?.template ?? "trade").replace(/_/g, " ").toLowerCase();
      setToast(`Booked ${tr.tradeId} · ${what}`);
    }
    prevStatus.current = snap ? (tr?.status ?? "NONE") : undefined;
  }, [snap]);
  useEffect(() => { if (!toast) return; const id = setTimeout(() => setToast(null), 3000); return () => clearTimeout(id); }, [toast]);

  const run = useCallback(async (key: string, body: Json) => {
    setBusy(key); setErr(null);
    const go = () => run(key, body);
    try {
      await sse("/api/act", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, (ev, d) => {
        if (ev === "trace") pushTrace(d as Trace);
        else if (ev === "snapshot") takeSnap(d as Snap);
        else if (ev === "error") setErr({ msg: d.message, retry: go });
      });
    } catch (e) { setErr({ msg: (e as Error).message, retry: go }); }
    setBusy(null);
  }, [pushTrace, takeSnap]);

  const newTrade = useCallback(() => {
    traceRef.current = []; setTrace([]);
    setIdea(IDEA_A); setDate(CHIPS[0].date); setReply(""); setComment(""); setDraft(null); setEdited(false); setErr(null);
    setSnap((s) => s && { ...s, pending: null, trade: null, plan: null, monitor: null, alerts: [], postMortem: null, cards: [], trace: [] });
    run("newTrade", { action: "newTrade" });
  }, [run]);

  const replay = useCallback(async () => {
    setBusy("replay"); setErr(null);
    try {
      await sse("/api/replay?ms=300", undefined, (ev, d) => {
        if (ev === "trace") pushTrace(d as Trace);
        if (ev === "tick") setSnap((s) => s && { ...s, day: d.day });
        if (ev === "error") setErr({ msg: d.message, retry: replay });
      });
      const s = await (await fetch("/api/session")).json(); takeSnap(s);
    } catch (e) { setErr({ msg: (e as Error).message, retry: replay }); }
    setBusy(null);
  }, [pushTrace, takeSnap]);

  /* ---------- derive the current step ---------- */
  const step = useMemo(() => {
    if (!snap) return 0;
    const k = snap.pending?.kind; const tr = snap.trade;
    if (tr?.status === "TERMINATED") return snap.postMortem ? 8 : 7;
    if (k === "CONFIRM_UNWIND") return 7;
    if (k === "DECIDE_ALERT") return 6;
    if (k === "APPROVE_PLAN") return 4;
    if (snap.plan) return 5;
    if (tr) return 3;
    if (k === "CONFIRM_TICKET") return 2;
    return 1;
  }, [snap]);

  const working = busy !== null;
  const loading = working || !snap;
  const lastReply = [...trace].reverse().find((t) => t.kind === "text");

  /* ---------- editable plan helpers ---------- */
  const normalised = () => {
    if (!draft) return undefined;
    const p = JSON.parse(JSON.stringify(draft)); const sum = p.pillars.reduce((s: number, x: Json) => s + x.weight, 0) || 1;
    p.pillars.forEach((x: Json) => (x.weight = Math.round((x.weight / sum) * 10000) / 10000));
    const diff = 1 - p.pillars.reduce((s: number, x: Json) => s + x.weight, 0); p.pillars[0].weight = Math.round((p.pillars[0].weight + diff) * 10000) / 10000;
    return p;
  };
  const edit = (fn: (d: Json) => void) => { const d = JSON.parse(JSON.stringify(draft)); fn(d); setDraft(d); setEdited(true); };

  /* ---------- the "now" panel ---------- */
  const now = (() => {
    if (!snap) return null;
    const idle = busy === null;
    switch (step) {
      case 1: return {
        title: "Describe your trade idea", why: "Write the view in your own words. The assistant turns it into a structured OTC ticket and checks it against booking rules before anything is booked.",
        body: (
          <>
            <textarea aria-label="Trade idea" value={idea} onChange={(e) => setIdea(e.target.value)} />
            <div className="replay-note"><strong>Market replay: auction-supply shock.</strong> Quiet drift for about a month, then on day 35 a 10y auction stops through and fiscal-worry headlines turn: two pillars break, an alert fires, you decide, unwind, and the assistant learns.</div>
            <div className="chips" role="group" aria-label="Example ideas">{CHIPS.map((c) => <button key={c.label} className={`chip${idea === c.text ? " on" : ""}`} onClick={() => { setIdea(c.text); setDate(c.date); }}>{c.label}</button>)}</div>
          </>
        ),
        action: <Btn primary busy={busy === "intake"} busyLabel="Building ticket…" disabled={!idea.trim() || !idle} onClick={() => run("intake", { action: "intake", text: idea, tradeDate: date })}>Send idea</Btn>,
      };
      case 2: return { title: "Review the ticket", why: "Nothing is booked yet. Check legs, DV01 and clearing, then confirm to send it to the booking system.", action: <Btn title="Gate 1: nothing is booked until you confirm" primary busy={busy === "confirmTicket"} busyLabel="Booking…" disabled={!idle} onClick={() => run("confirmTicket", { action: "confirmTicket", gateId: snap.pending!.gateId })}>Confirm &amp; book</Btn> };
      case 3: return { title: "Booking and drafting the plan", why: "The trade is booked. The assistant is turning your thesis into pillars with measurable indicators and thresholds.", action: <Btn primary busy busyLabel="Drafting plan…" onClick={() => {}}>Working</Btn> };
      case 4: return { title: "Approve the monitoring plan", why: "These pillars and thresholds decide when you get alerted. Adjust weights or thresholds if you disagree, then approve to start monitoring.", body: <textarea aria-label="Optional note for the audit log" placeholder="Optional note for the audit log, e.g. why you changed a threshold" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />, action: <Btn title="Gate 2: monitoring starts only with your approval" primary busy={busy === "approvePlan"} busyLabel="Starting monitor…" disabled={!idle} onClick={() => { run("approvePlan", { action: "approvePlan", gateId: snap.pending!.gateId, plan: edited ? normalised() : undefined, comment: comment.trim() || undefined }); setComment(""); }}>{edited ? "Approve edited plan" : "Approve plan"}</Btn> };
      case 5: return {
        title: "Monitoring the thesis", why: snap.day === 0 ? "Run the replay to watch the thesis day by day. It pauses when something needs your decision." : `Day ${snap.day} of ${snap.totalDays - 1}. The replay pauses when something needs your decision.`,
        action: <Btn primary busy={busy === "replay"} busyLabel="Running replay…" disabled={!idle} onClick={replay}>Run replay</Btn>,
        foot: "Market replay: auction-supply shock. Quiet drift for about a month, then on day 35 a 10y auction stops through and fiscal-worry headlines turn: two pillars break, an alert fires, you decide, unwind, and the assistant learns. Replay uses historical-style sample data.",
      };
      case 6: { const a = snap.pending!.payload;
        return { title: "An alert needs your decision", why: `${a.message} Tell the assistant what to do, in plain words: hold, reduce by a fraction, or unwind.`,
          body: <input className="txt" aria-label="Your decision" placeholder='e.g. "unwind it" or "hold, I want to see one more week"' value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === "Enter" && reply.trim() && idle && (run("decide", { action: "decideAlert", gateId: snap.pending!.gateId, reply }), setReply(""))} />,
          action: <><Btn title="Gate 3: you decide; the suggestion is only a suggestion" primary busy={busy === "decide"} busyLabel="Sending…" disabled={!reply.trim() || !idle} onClick={() => { run("decide", { action: "decideAlert", gateId: snap.pending!.gateId, reply }); setReply(""); }}>Send</Btn>
            {["Unwind it", "Hold"].map((q) => <Btn key={q} small quiet disabled={!idle} onClick={() => setReply(q === "Hold" ? "Hold, I want to see more" : "Take it off, unwind the whole position")}>{q}</Btn>)}</> };
      }
      case 7: if (snap.pending?.kind === "CONFIRM_UNWIND") return { title: "Confirm the unwind", why: `An offsetting package will close the position. Estimated realised P&L ${money(snap.pending.payload.realizedPnlEstimate)}. Confirm to book it.`, action: <Btn title="Books the offsetting trade and closes the position" primary busy={busy === "confirmUnwind"} busyLabel="Unwinding…" disabled={!idle} onClick={() => run("confirmUnwind", { action: "confirmUnwind", gateId: snap.pending!.gateId })}>Confirm unwind</Btn> };
        return { title: "Writing the post-mortem", why: "The position is closed. The assistant is writing up what happened.", action: <Btn primary busy busyLabel="Writing…" onClick={() => {}}>Working</Btn> };
      default: return { title: "Done: review what was learned", why: "The post-mortem and lessons are saved to memory and will shape the next trade's monitoring plan.", action: <Btn primary busy={busy === "newTrade"} busyLabel="Resetting…" disabled={!idle} onClick={() => newTrade()}>New trade (keeps memory)</Btn> };
    }
  })();

  /* ---------- recap ---------- */
  const recap = snap && step === 8 ? (() => {
    const crit = snap.alerts.filter((a) => a.severity === "CRITICAL").length;
    const broken = snap.plan ? snap.plan.pillars.filter((p: Json) => snap.monitor?.pillars[p.pillarId] === "BROKEN").map((p: Json) => p.pillarId) : [];
    const fixes = trace.filter((t) => t.title === "fix_ticket" && t.status === "done").length;
    return { crit, broken, fixes, last: snap.lessons[snap.lessons.length - 1], lessons: snap.lessons };
  })() : null;

  return (
    <>
      {loading && <div className="topbar" role="progressbar" aria-label="Working"><i /></div>}
      <header className="app">
        <span className="name">Tenor</span><span className="desk">Your copilot for OTC trades · Rates desk · PM</span><span className="spacer" />
        <button className="link" onClick={() => setAudit(true)}>Audit log</button>
        {snap && step > 1 && <button className="link" disabled={working} onClick={() => newTrade()}>New trade</button>}
      </header>

      <nav className="stepper" aria-label="Workflow">
        {STEPS.map(([label, g], i) => { const n = i + 1; const cls = n < step ? "done" : n === step ? "cur" : "";
          return <div key={label} className={`step ${cls}`} aria-current={n === step ? "step" : undefined}><span className="dot">{n < step ? "✓" : n}</span><span className="lbl">{label}</span>{g && <span className="gate">Gate</span>}</div>; })}
      </nav>

      <main>
        {err && <div className="err" role="alert"><span>{err.msg}</span><Btn small onClick={err.retry}>Retry</Btn></div>}

        {!snap ? <div className="card"><div className="skel" style={{ width: "40%" }} /><div className="skel" /><div className="skel" style={{ width: "70%" }} /></div> : now && (
          <section className="now" aria-live="polite">
            <div className="eyebrow">Step {step} of 8</div>
            <div className="title">{now.title}</div>
            <div className="why">{now.why}</div>
            {"body" in now && now.body}
            <div className="actions">{now.action}</div>
            {"foot" in now && now.foot && <div className="foot">{now.foot}</div>}
            {lastReply && step === 1 && <Md>{lastReply.title}</Md>}
          </section>
        )}

        <div className="grid">
          <div>
            <section className="card" aria-label="Ticket">
              <h2>Ticket {snap?.trade && <span className="badge ok">{snap.trade.status}</span>}{ticket && <span style={{ marginLeft: "auto" }}><CopyTicket ticket={ticket} /></span>}</h2>
              <TicketView snap={snap} gate={gate} working={working && !snap?.trade && !gate} />
            </section>

            <section className="card" aria-label="Thesis health">
              <h2>Thesis health</h2>
              <HealthView snap={snap} draft={draft} edit={edit} editable={step === 4 && !working} working={working && !snap?.plan} gate={gate} />
            </section>
          </div>

          <div>
            <section className="card" aria-label="Alerts">
              <h2>Alerts</h2>
              {!snap?.alerts.length ? busy !== null ? <><div className="skel" style={{ width: "60%" }} /><div className="skel" /><div className="skel" style={{ width: "80%" }} /></> : <div className="empty">{step < 5 ? "Alerts will appear once monitoring starts." : "No alerts so far. The thesis is on track."}</div> :
                [...snap.alerts].reverse().map((a) => (
                  <div className="alert" key={a.alertId}>
                    <span className={`sev ${a.severity}`}>{a.severity}</span> <span className="muted">day {a.day} · {a.date}</span>
                    <div>{a.message}</div>
                    <div className="muted">Health {fmt(a.healthScore, 0)} · P&amp;L {money(a.pnlUsd)} · suggested: {a.suggestedAction.toLowerCase()} (a suggestion, your call)</div>
                    {a.evidence?.slice(0, 3).map((e: Json, i: number) => <div className="small muted" key={i}>• {e.text}</div>)}
                    {a.pmResponse && <div className="small">You: “{a.pmResponse}”</div>}
                  </div>))}
            </section>

            <section className="card" aria-label="Assistant activity">
              <h2>Assistant activity</h2>
              <div className="trace">
                {!trace.length && <div className="empty">Nothing yet. Activity shows here as the assistant works.</div>}
                {traceRows(trace).map(({ t, text, state }) => (
                  <div className="tr" key={t.id}>
                    <span className={`ic ${state === "corrected" ? "corrected" : t.status === "failed" ? "failed" : t.kind === "gate" ? "gate" : t.kind === "user" ? "user" : "done"}`}>
                      {t.status === "running" || t.status === "pending" ? <Spin /> : state === "corrected" ? "↻" : t.status === "failed" ? "!" : t.kind === "user" ? "›" : "✓"}
                    </span>
                    <div>{t.kind === "text" ? <Md>{text}</Md> : <div className="tt">{text}</div>}</div>
                    <span className="ms">{t.ms !== undefined && t.status !== "running" ? `${fmt(t.ms / 1000, 1)}s` : ""}</span>
                  </div>))}
                {busy && trace.at(-1)?.status === "done" && <div className="tr"><span className="ic"><Spin /></span><div className="tt muted">Working…</div><span /></div>}
              </div>
            </section>

            {snap && step >= 7 && (
              <section className="card recap" aria-label="Recap">
                <h2>{step === 8 ? "Recap" : "Post-mortem"}</h2>
                {snap.postMortem ? <Md>{snap.postMortem.replace(/^\s*SIMULATED\.?\s*/, "")}</Md> : <div className="skel" />}
                {recap && (
                  <>
                    <strong>What the assistant did</strong>
                    <ul>
                      <li>Built and checked the ticket{recap.fixes ? `, fixing ${recap.fixes} booking issue${recap.fixes > 1 ? "s" : ""} on its own` : ""}.</li>
                      <li>Drafted {snap.plan?.pillars.length} thesis pillars you approved, then monitored {snap.totalDays > 0 ? "day by day" : ""}.</li>
                      <li>Raised {recap.crit} critical alert{recap.crit === 1 ? "" : "s"}; you decided, and nothing was booked without your confirmation.</li>
                    </ul>
                    <strong>What it learned</strong>
                    <ul>
                      {recap.lessons.length ? recap.lessons.map((l: Json, li: number) => <li key={l.lessonId ?? li}><Md>{l.text}</Md></li>) : <li>No new lesson recorded.</li>}
                      {Object.entries(snap.trust).filter(([, v]) => v !== 1).map(([k, v]) => <li key={k}>Now trusts <b>{k.replace("sentiment:", "news: ")}</b> {v > 1 ? "more" : "less"} ({fmt(v, 2)}×) when weighting future plans.</li>)}
                    </ul>
                    {snap.cards.slice(-2).map((c, ci) => <div className="note" key={`${c.cardId}-${ci}`}><strong>Memory check: </strong>{c.decision}<div className="muted">{c.rationale}</div></div>)}
                    {recap.last && recap.last.scope !== "TEAM" && <div style={{ marginTop: 8 }}><Btn small busy={busy === "promote"} busyLabel="Sharing…" disabled={working} onClick={() => run("promote", { action: "promoteLesson", lessonId: recap.last.lessonId })}>Share lesson with the team</Btn></div>}
                  </>
                )}
              </section>
            )}
          </div>
        </div>
      </main>

      {audit && <Audit snap={snap} onClose={() => setAudit(false)} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function ticketText(t: Json): string {
  const head = `${t.template.replace("_", " ").toLowerCase()} | ${t.direction.toLowerCase()} | ${t.clearingVenue} | trade date ${t.tradeDate} | ${money(t.targetDv01)}/bp per leg`;
  const legs = t.legs.map((l: Json) => `${l.payReceive === "PAY_FIXED" ? "Pay" : "Receive"} ${l.tenorYears}y SOFR, notional ${money(l.notional).slice(1)}, fixed ${l.fixedRate === null ? "at market" : `${fmt(l.fixedRate, 3)}%`}, ${l.effective} to ${l.maturity}`);
  return [head, ...legs].join("\n");
}

function CopyTicket({ ticket }: { ticket: Json }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const id = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(id); }, [copied]);
  return <Btn small quiet onClick={() => { navigator.clipboard.writeText(ticketText(ticket)).then(() => setCopied(true), () => {}); }}>{copied ? "Copied" : "Copy"}</Btn>;
}

function TicketView({ snap, gate, working }: { snap: Snap | null; gate: Snap["pending"]; working: boolean }) {
  const t: Json | null = snap?.trade?.ticket ?? (gate?.kind === "CONFIRM_TICKET" ? gate.payload : null);
  if (!snap || working) return <><div className="skel" style={{ width: "50%" }} /><div className="skel" /><div className="skel" style={{ width: "80%" }} /></>;
  if (!t) return <div className="empty">Your ticket appears here once you describe an idea.</div>;
  return (
    <>
      <div className="muted" style={{ marginBottom: 6 }}>{t.template.replace("_", " ").toLowerCase()} · {t.direction.toLowerCase()} · {t.clearingVenue} · trade date {t.tradeDate} · {money(t.targetDv01)}/bp per leg</div>
      <table className="t">
        <thead><tr><th>Leg</th><th className="r">Notional</th><th className="r">Fixed</th><th>Effective → maturity</th><th className="r">DV01</th></tr></thead>
        <tbody>{t.legs.map((l: Json) => (
          <tr key={l.legId}><td><span className={l.payReceive === "PAY_FIXED" ? "pay" : "rec"}>{l.payReceive === "PAY_FIXED" ? "Pay" : "Receive"}</span> {l.tenorYears}y SOFR</td>
            <td className="r">{money(l.notional).slice(1)}</td><td className="r">{l.fixedRate === null ? "at market" : `${fmt(l.fixedRate, 3)}%`}</td><td>{l.effective} → {l.maturity}</td><td className="r">{fmt(l.dv01, 0)}</td></tr>))}</tbody>
      </table>
      {t.defaultsApplied?.length > 0 && <div className="foot">Defaults applied: {t.defaultsApplied.join("; ")}</div>}
    </>
  );
}

function HealthView({ snap, draft, edit, editable, working, gate }: { snap: Snap | null; draft: Json | null; edit: (fn: (d: Json) => void) => void; editable: boolean; working: boolean; gate: Snap["pending"] }) {
  const plan: Json | null = draft ?? snap?.plan ?? null;
  if (!snap || working) return <><div className="skel" style={{ width: "40%" }} /><div className="skel" /><div className="skel" style={{ width: "75%" }} /></>;
  if (!plan) return <div className="empty">The monitoring plan appears here after the trade is booked.</div>;
  const m = snap.monitor;
  const changes: Json[] = gate?.kind === "APPROVE_PLAN" ? gate.payload.weightChanges ?? [] : [];
  return (
    <>
      {m && <div className="health"><span className="big" style={{ color: m.health < 50 ? "var(--bad)" : m.health < 80 ? "var(--warn)" : "var(--ok)" }}>{fmt(m.health, 0)}</span><span className="muted">health score · day {snap.day}</span></div>}
      {m && <Chart snap={snap} />}
      {plan.pillars.map((p: Json, pi: number) => {
        const st = m?.pillars?.[p.pillarId] ?? "INTACT"; const ch = changes.find((c) => c.index === pi);
        return (
          <div className="pillar" key={p.pillarId}>
            <span className={`pd ${st}`} title={st} />
            <div><div className="nm">{p.statement}</div>
              <div className="stmt">{p.indicators.map((i: Json) => i.rationale).join(" · ")}</div>
              {editable && p.indicators.filter((i: Json) => i.rule.type !== "sentiment").map((i: Json, ii: number) => (
                <div className="small muted" key={i.indicatorId} style={{ marginTop: 4 }}>{(i.catalogKey ?? "").replace(/_/g, " ").toLowerCase()} {i.rule.op}{" "}
                  <input className="num" aria-label="Threshold" type="number" step="any" value={i.rule.value} onChange={(e) => edit((d) => (d.pillars[pi].indicators[ii].rule.value = Number(e.target.value)))} /></div>))}
              {ch && Math.abs(ch.after - ch.before) > 0.001 && <div className="small muted">Weight adjusted from {pct(ch.before)} by what memory learned.</div>}
            </div>
            <div style={{ textAlign: "right" }}>
              {editable ? <><input className="num" aria-label="Weight %" type="number" min={1} max={100} value={Math.round(p.weight * 100)} onChange={(e) => edit((d) => (d.pillars[pi].weight = Math.max(0.01, Number(e.target.value) / 100)))} /> %</> : <><div className="bar"><i style={{ width: pct(p.weight) }} /></div><div className="small muted">{pct(p.weight)} · {st.toLowerCase()}</div></>}
            </div>
          </div>);
      })}
      <div className="foot">Limits: stop {fmt(plan.limits.stopLossBp, 0)}bp on 2s10s · stop {money(plan.limits.stopLossUsd)} · target {money(plan.limits.takeProfitUsd)} · review {plan.limits.reviewDate}</div>
    </>
  );
}

function Chart({ snap }: { snap: Snap }) {
  const pts = snap.series.filter((p) => p.spread !== null) as { day: number; spread: number }[];
  if (pts.length < 2) return null;
  const W = 520, H = 110, P = 6; const entry = snap.entrySpread ?? pts[0].spread; const stop = snap.stopBp !== null ? entry + snap.stopBp : null;
  const ys = [...pts.map((p) => p.spread), entry, ...(stop !== null ? [stop] : [])]; const lo = Math.min(...ys) - 3, hi = Math.max(...ys) + 3;
  const x = (d: number) => P + (d / Math.max(1, snap.totalDays - 1)) * (W - 2 * P); const y = (v: number) => H - P - ((v - lo) / (hi - lo)) * (H - 2 * P);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="2s10s spread since entry" style={{ display: "block", marginBottom: 6 }}>
      <line x1={P} x2={W - P} y1={y(entry)} y2={y(entry)} stroke="#9ca3af" strokeDasharray="3 3" />
      {stop !== null && <line x1={P} x2={W - P} y1={y(stop)} y2={y(stop)} stroke="#b91c1c" strokeDasharray="3 3" />}
      <polyline fill="none" stroke="#1d4ed8" strokeWidth="1.6" points={pts.map((p) => `${x(p.day)},${y(p.spread)}`).join(" ")} />
      {snap.alerts.map((a) => { const p = pts.find((q) => q.day === a.day); return p ? <circle key={a.alertId} cx={x(p.day)} cy={y(p.spread)} r="3.5" fill={a.severity === "CRITICAL" ? "#b91c1c" : a.severity === "WARN" ? "#d97706" : "#047857"} /> : null; })}
      <text x={W - P} y={y(entry) - 3} fontSize="9" fill="#6b7280" textAnchor="end">entry {fmt(entry, 0)}bp</text>
      {stop !== null && <text x={W - P} y={y(stop) - 3} fontSize="9" fill="#b91c1c" textAnchor="end">stop {fmt(stop, 0)}bp</text>}
    </svg>
  );
}

function Audit({ snap, onClose }: { snap: Snap | null; onClose: () => void }) {
  const rows = snap?.audit ?? [];
  return (
    <>
      <div className="drawer-bg" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Audit log">
        <div style={{ display: "flex", alignItems: "center" }}><h2 style={{ margin: 0 }}>Audit log</h2><span className="spacer" /><button className="link" onClick={onClose}>Close</button></div>
        <div className="muted" style={{ margin: "6px 0 10px" }}>Every decision, by you or the assistant, with its reason. Append-only.</div>
        {!rows.length && <div className="empty">No events yet.</div>}
        {rows.map((a, i) => (
          <div className="au" key={i}>
            <div><span className="a">{a.action}</span><span className={`badge who ${a.actor === "PM" ? "you" : a.actor === "AGENT" ? "bot" : "sys"}`}>{a.actor === "PM" ? "You" : a.actor === "AGENT" ? "Assistant" : "System"}</span><span className="ts">{new Date(a.ts).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" })}</span></div>
            <div>{a.rationale}</div>
            <details><summary>Technical details</summary>
              {a.promptHash && <div>prompt {a.promptHash}</div>}
              <pre>{JSON.stringify({ inputs: a.inputs, result: a.result }, null, 1)}</pre></details>
          </div>))}
      </aside>
    </>
  );
}

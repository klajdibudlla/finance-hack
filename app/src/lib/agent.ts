/**
 * Gemini function-calling agent loop. The model decides the order of tool calls and reads each result; deterministic
 * code owns every state change and every human gate. The model can REQUEST a booking / plan approval / unwind, but
 * the request only opens a PM gate; the action itself runs in code after the PM confirms (the model has no book/unwind tool).
 * Every model step and tool call is streamed to the UI trace and appended to the audit log. Fallback chain per call:
 * primary model -> fallback model -> deterministic ScriptedAgentModel, so the demo never dies.
 */
import { z } from "zod";
import { CATALOG } from "./catalog";
import { autoFix } from "./booking";
import { annuity, interpPar, round, spread2s10s } from "./curve";
import { stripFence, thinkingConfig } from "./llm";
import { assertNumbersSourced, type Orchestrator } from "./orchestrator";
import { curveFromTick } from "./monitor";
import { IntakeResult, MonitoringPlan } from "./schemas";
import { notionalForDv01, legDv01 } from "./risk";
import { INTAKE_A, plan as cannedPlan } from "../fixtures/scenarioA.llm";

export type Part = Record<string, unknown>;
export type Content = { role: "user" | "model"; parts: Part[]; _model?: string };
export type Call = { name: string; args: Record<string, unknown> };
export interface ToolDecl { name: string; description: string; parameters: Record<string, unknown> }
export interface StepOut { content: Content; calls: Call[]; text: string }
export interface AgentModel { readonly label: string; step(history: Content[], system: string, tools: ToolDecl[]): Promise<StepOut> }

export type TraceStatus = "running" | "done" | "failed";
export interface TraceEvent {
  id: number; ts: string; kind: "user" | "model" | "tool" | "gate" | "system" | "text";
  title: string; args?: string; result?: string; status: TraceStatus; model?: string; ms?: number; fallbackFrom?: string[]; gate?: boolean;
}

/* ---------------- tool declarations ---------------- */
const S = (description: string) => ({ type: "STRING", description });
const N = (description: string) => ({ type: "NUMBER", description });
const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({ type: "OBJECT", properties, required });

export const TOOLS: ToolDecl[] = [
  { name: "get_market_snapshot", description: "Current SOFR par swap curve points, 2s10s spread (bp) and other catalog levels at the trade's entry date.", parameters: obj() },
  { name: "price_curve", description: "Par rate, annuity and DV01 per USD 1mm notional for a SOFR swap tenor, from the deterministic pricer.", parameters: obj({ tenor_years: N("integer 1-30") }, ["tenor_years"]) },
  { name: "compute_dv01_weights", description: "DV01-neutral round-lot notionals for a two-leg curve trade (short tenor receive, long tenor pay for a steepener).", parameters: obj({ short_tenor: N("e.g. 2"), long_tenor: N("e.g. 10"), target_dv01: N("USD per bp per leg") }, ["short_tenor", "long_tenor", "target_dv01"]) },
  { name: "search_memory", description: "Search Cognee agent memory (lessons from past post-mortems, learned indicator trust).", parameters: obj({ query: S("what to recall") }, ["query"]) },
  { name: "build_ticket", description: "Build the OTC ticket from the PM's idea using the deterministic pricer and market conventions (spot T+2, SOFR, LCH, ACT/360). Saves it as the draft ticket.", parameters: obj({
      template: S("CURVE_TRADE | VANILLA_IRS | BUTTERFLY | SWAPTION | CAP_FLOOR | ZC_INFLATION | XCCY_BASIS"), direction: S("STEEPENER | FLATTENER | PAY | RECEIVE"),
      tenors_years: { type: "ARRAY", items: { type: "NUMBER" }, description: "e.g. [2,10]" }, target_dv01: N("USD per bp, e.g. 100000"), clearing_venue: S("LCH | CME | BILATERAL"),
      counterparty: S("optional counterparty"), thesis_text: S("the PM's thesis, verbatim"), trade_date: S("YYYY-MM-DD from the PM event") },
    ["template", "direction", "tenors_years", "target_dv01", "thesis_text", "trade_date"]) },
  { name: "validate_ticket", description: "Run the mock booking system's validation on the draft ticket. Returns error codes (holiday effective date, round lot, DV01 neutrality, calendars, CSA).", parameters: obj() },
  { name: "fix_ticket", description: "Apply the deterministic auto-fixes for fixable validation errors (e.g. roll an effective date on a holiday to the next business day).", parameters: obj() },
  { name: "request_pm_confirmation_to_book", description: "GATE 1. Ask the PM to confirm the draft ticket. Only works when the draft passes validation. Booking happens in code after the PM confirms; you receive the booking result.", parameters: obj({ summary: S("one-line summary for the PM") }, ["summary"]) },
  { name: "build_monitoring_plan", description: "Submit the monitoring plan: 2-5 falsifiable pillars with weights summing to 1, indicators ONLY from the declared catalog (or sentiment queries), thresholds, trade limits. Validated by Zod; weights are re-weighted by learned trust.", parameters: obj({ plan_json: S("JSON string of the MonitoringPlan object") }, ["plan_json"]) },
  { name: "request_pm_plan_approval", description: "GATE 2. Ask the PM to approve (or edit) the proposed monitoring plan. Only works after build_monitoring_plan succeeded.", parameters: obj({ summary: S("one-line summary") }, ["summary"]) },
  { name: "evaluate_thesis_health", description: "Deterministic readout: pillar statuses, thesis health 0-100, MTM P&L, DV01, alerts so far, evidence.", parameters: obj() },
  { name: "mongo_find", description: "Read-only query on an allowed MongoDB collection (trades, plans, observations, alerts, audit, news, lessons, resolutions, notes).", parameters: obj({ collection: S("collection name"), filter_json: S("JSON filter, '{}' for all") }, ["collection"]) },
  { name: "mongo_note", description: "Save a short analyst note to MongoDB (collection notes).", parameters: obj({ text: S("note text") }, ["text"]) },
  { name: "write_audit", description: "Append a rationale entry to the append-only audit log.", parameters: obj({ action: S("short action name"), rationale: S("why") }, ["action", "rationale"]) },
  { name: "request_unwind_confirmation", description: "GATE 3b. Ask the PM to confirm an offsetting unwind of the live trade after the PM said to take it off. The unwind is executed in code only after the PM confirms.", parameters: obj({ reasoning: S("why") }, ["reasoning"]) },
  { name: "write_post_mortem", description: "Write the ~150 word post-mortem after the unwind. Start with 'SIMULATED.'. Quote ONLY numbers from the FACTS in the unwind result; anything else is rejected.", parameters: obj({ text: S("post-mortem text") }, ["text"]) },
  { name: "write_lesson", description: "Derive the lesson from which indicators broke first, store it in Cognee memory, and update indicator trust (self-improvement).", parameters: obj() },
];

export const AGENT_SYSTEM = `You are Tenor, the OTC trade copilot agent for a hedge-fund rates PM. Everything is SIMULATED.
You work by calling tools; decide the order yourself, read every result, and continue until the task for the current event is done, then reply with a short plain-text summary.
Hard rules (enforced in code, so do not try to bypass them): you cannot book, amend or unwind anything yourself. You can only REQUEST the PM's confirmation (request_pm_confirmation_to_book, request_pm_plan_approval, request_unwind_confirmation); the PM decides, then you receive the outcome. Never invent numbers: all prices, DV01s, notionals and P&L come from tools. Monitoring indicators come only from the declared catalog:
${Object.entries(CATALOG).map(([k, v]) => `${k} (${v.description}, ${v.units})`).join("; ")}.
Events arrive as JSON user messages:
- {"event":"pm_idea","text","tradeDate"}: search_memory for relevant lessons, build_ticket from the idea (infer fields, keep defaults), validate_ticket; if it fails with fixable errors call fix_ticket and validate again; then request_pm_confirmation_to_book. If a required field truly cannot be inferred, ask ONE bundled question as plain text instead.
- After the booking result arrives: build_monitoring_plan (2-5 falsifiable pillars, weights sum to 1, break thresholds well beyond noise: spreads move ~1-2bp a day; avoid outright rate levels as indicators; include one sentiment indicator on the narrative; list needed series missing from the catalog in missingSeries; use lessons from memory), then request_pm_plan_approval.
- {"event":"alert","alert"}: call evaluate_thesis_health, then explain in 2-3 sentences what broke and suggest HOLD, REDUCE or UNWIND (a suggestion only).
- {"event":"pm_reply","text"}: if the PM wants out ("take it off", "unwind"), call request_unwind_confirmation; if hold or reduce, acknowledge in text.
- After the unwind result: write_post_mortem (only numbers from FACTS), then write_lesson, then a one-line wrap-up.
Plan JSON shape: {"tradeId","pillars":[{"pillarId","statement","rationale","weight","indicators":[{"indicatorId","kind":"quant|event|sentiment","catalogKey":CatalogKey|null,"query":string|null,"rule":{"type":"threshold","op","value","consecutive":2}|{"type":"event","op","value"}|{"type":"sentiment","breakBelow":-0.3,"halfLifeDays":3},"rationale"}]}],"limits":{"stopLossUsd"<0,"takeProfitUsd">0,"stopLossBp"<0,"maxHoldDays","reviewDate":"YYYY-MM-DD","rationale"},"missingSeries":[]}`;

/* ---------------- models ---------------- */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wire = (history: Content[], model: string) =>
  history.map((c) => ({ role: c.role, parts: c.parts.map((p) => { const q = { ...p }; if (c._model && c._model !== model) delete q.thoughtSignature; return q; }) }));

export class GeminiAgentModel implements AgentModel {
  constructor(private apiKey: string, readonly model: string, private opts: { retries?: number; timeoutMs?: number; baseDelayMs?: number; endpoint?: string } = {}) {}
  get label() { return `gemini:${this.model}`; }
  async step(history: Content[], system: string, tools: ToolDecl[]): Promise<StepOut> {
    const { retries = 2, timeoutMs = 8_000, baseDelayMs = 400, endpoint = "https://generativelanguage.googleapis.com/v1beta" } = this.opts;
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] }, contents: wire(history, this.model),
      tools: [{ functionDeclarations: tools }], toolConfig: { functionCallingConfig: { mode: "AUTO" } },
      generationConfig: { temperature: 0, maxOutputTokens: 4096, ...thinkingConfig(this.model) },
    });
    let last = "";
    for (let a = 0; a < retries; a++) {
      try {
        const res = await fetch(`${endpoint}/models/${encodeURIComponent(this.model)}:generateContent`, { method: "POST", headers: { "x-goog-api-key": this.apiKey, "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(timeoutMs) });
        if (res.ok) {
          const j = (await res.json()) as { candidates?: { content?: { parts?: Part[] } }[] };
          const parts = j.candidates?.[0]?.content?.parts ?? [];
          if (!parts.length) throw new Error("empty response");
          const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall as { name: string; args?: Record<string, unknown> }).map((c) => ({ name: c.name, args: c.args ?? {} }));
          const text = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text as string).join("");
          return { content: { role: "model", parts, _model: this.model }, calls, text };
        }
        last = `HTTP ${res.status}`;
        if (![429, 500, 502, 503, 504].includes(res.status)) throw Object.assign(new Error(`${this.model} ${last}`), { fatal: true });
      } catch (e) {
        if ((e as { fatal?: boolean }).fatal) throw e;
        last = (e as Error).message;
      }
      if (a < retries - 1) await sleep(baseDelayMs * 2 ** a);
    }
    throw new Error(`${this.model} unavailable (${last})`);
  }
}

const fr = (name: string, response: unknown): Part => ({ functionResponse: { name, response } });
const lastUser = (h: Content[]) => [...h].reverse().find((c) => c.role === "user");
const lastResponse = (c: Content | undefined) => c?.parts.map((p) => p.functionResponse as { name: string; response: Record<string, unknown> } | undefined).filter(Boolean).pop();

/** Deterministic stand-in for the model: same tools, same order the model is asked to follow. Used in tests and as the last fallback. */
export class ScriptedAgentModel implements AgentModel {
  readonly label = "mock";
  async step(history: Content[]): Promise<StepOut> {
    const u = lastUser(history)!;
    const text = (u.parts.find((p) => typeof p.text === "string")?.text as string | undefined) ?? "";
    const call = (name: string, args: Record<string, unknown> = {}): StepOut => ({ content: { role: "model", parts: [{ functionCall: { name, args } }], _model: "mock" }, calls: [{ name, args }], text: "" });
    const say = (t: string): StepOut => ({ content: { role: "model", parts: [{ text: t }], _model: "mock" }, calls: [], text: t });
    const r = lastResponse(u);
    if (!r) {
      let ev: { event?: string; text?: string; tradeDate?: string } = {};
      try { ev = JSON.parse(text); } catch { /* not an event */ }
      if (ev.event === "pm_idea") return call("search_memory", { query: ev.text ?? "steepener" });
      if (ev.event === "alert") return call("evaluate_thesis_health");
      if (ev.event === "pm_reply") return /take it off|unwind|close|get out/i.test(ev.text ?? "") ? call("request_unwind_confirmation", { reasoning: `PM said: ${ev.text}` }) : say(`Understood: ${ev.text}. Keeping the trade on and monitoring.`);
      return say("Nothing to do.");
    }
    const res = r.response;
    switch (r.name) {
      case "search_memory": {
        const ev = JSON.parse(String(history.find((c) => c.role === "user")?.parts.find((p) => typeof p.text === "string")?.text ?? "{}"));
        const idea = JSON.parse(INTAKE_A);
        const lastIdea = [...history].reverse().map((c) => { try { return JSON.parse(String(c.parts.find((p) => typeof p.text === "string")?.text ?? "")); } catch { return null; } }).find((x) => x?.event === "pm_idea") ?? ev;
        return call("build_ticket", { template: idea.template, direction: idea.direction, tenors_years: idea.tenorsYears, target_dv01: idea.targetDv01, clearing_venue: idea.clearingVenue, thesis_text: idea.thesisText, trade_date: lastIdea.tradeDate });
      }
      case "build_ticket": return call("validate_ticket");
      case "validate_ticket": return res.ok ? call("request_pm_confirmation_to_book", { summary: "2s10s steepener, DV01-neutral, cleared at LCH" }) : call("fix_ticket");
      case "fix_ticket": return call("validate_ticket");
      case "request_pm_confirmation_to_book":
        if (res.status === "booked") return call("build_monitoring_plan", { plan_json: cannedPlan(String(res.tradeId), String(res.reviewDate)) });
        return say(`Booking did not complete: ${JSON.stringify(res).slice(0, 200)}`);
      case "build_monitoring_plan": return res.error ? say(`Plan rejected: ${res.error}`) : call("request_pm_plan_approval", { summary: "3 pillars, catalog-only indicators" });
      case "request_pm_plan_approval": return say("Plan approved. Monitoring is live; run the replay to advance simulated days.");
      case "evaluate_thesis_health": return say(`Thesis health is ${res.health}. Broken pillars: ${(res.broken as string[]).join(", ") || "none"}. Suggestion (not an instruction): ${Number(res.health) < 40 ? "UNWIND" : Number(res.health) < 70 ? "REDUCE" : "HOLD"}.`);
      case "request_unwind_confirmation": {
        if (res.status === "unwound") {
          const f = res as { facts: string; qualitative: string };
          return call("write_post_mortem", { text: `SIMULATED. Trade closed on the PM's instruction. ${f.facts} ${f.qualitative} The CRITICAL alert fired on the shock day and the trade came off ahead of the stop-loss.` });
        }
        return say(`Unwind not completed: ${JSON.stringify(res).slice(0, 160)}`);
      }
      case "write_post_mortem": return res.error ? call("write_post_mortem", { text: `SIMULATED. ${(res.facts as string) ?? ""}` }) : call("write_lesson");
      case "write_lesson": return say("Post-mortem written and the lesson stored; indicator trust updated for the next plan.");
      default: return say("Done.");
    }
  }
}

export class ModelChain {
  constructor(private models: AgentModel[]) {}
  get primary() { return this.models[0]?.label ?? "mock"; }
  async step(history: Content[], system: string, tools: ToolDecl[]) {
    const failed: string[] = [];
    let err: unknown;
    for (const m of this.models) {
      try { const out = await m.step(history, system, tools); return { ...out, label: m.label, failed }; }
      catch (e) { failed.push(`${m.label}: ${(e as Error).message.slice(0, 80)}`); err = e; }
    }
    throw err;
  }
}

/* ---------------- session ---------------- */
const GATE = Symbol("gate");
type ToolResult = Record<string, unknown> | typeof GATE;
const short = (v: unknown, n = 140) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s.length > n ? s.slice(0, n) + "…" : s; };

export class AgentSession {
  history: Content[] = [];
  trace: TraceEvent[] = [];
  busy = false;
  private seq = 0;
  private listeners = new Set<(e: TraceEvent) => void>();
  private waiting: { responses: Part[]; rest: Call[]; call: Call } | null = null;
  private pmTries = 0;
  lessonWritten = false;
  maxSteps = 14;

  constructor(private orch: Orchestrator, private chain: ModelChain) {}

  subscribe(fn: (e: TraceEvent) => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit(e: Omit<TraceEvent, "id" | "ts"> & { id?: number }) {
    const ev: TraceEvent = { ...e, id: e.id ?? ++this.seq, ts: new Date().toISOString() };
    const i = this.trace.findIndex((t) => t.id === ev.id);
    if (i >= 0) this.trace[i] = ev; else this.trace.push(ev);
    for (const l of this.listeners) l(ev);
    return ev.id;
  }
  note(kind: TraceEvent["kind"], title: string, status: TraceStatus = "done", extra: Partial<TraceEvent> = {}) { return this.emit({ kind, title, status, ...extra }); }

  async send(event: Record<string, unknown>) {
    this.history.push({ role: "user", parts: [{ text: JSON.stringify(event) }] });
    this.note("user", `event: ${event.event}`, "done", { args: short(event, 200) });
    await this.run();
  }

  /** Called by code after a PM gate completes: gives the model the real outcome of the function call it made. */
  async resume(result: Record<string, unknown>) {
    const w = this.waiting;
    if (!w) return;
    this.waiting = null;
    const parts = [...w.responses, fr(w.call.name, result), ...w.rest.map((c) => fr(c.name, { status: "skipped", note: "another gate was pending; request again if still needed" }))];
    this.history.push({ role: "user", parts });
    await this.run();
  }

  private async run() {
    this.busy = true;
    try {
      for (let step = 0; step < this.maxSteps; step++) {
        const id = this.emit({ kind: "model", title: "Agent thinking", status: "running" });
        const t0 = Date.now();
        let out: Awaited<ReturnType<ModelChain["step"]>>;
        try { out = await this.chain.step(this.history, AGENT_SYSTEM, TOOLS); }
        catch (e) { this.emit({ id, kind: "model", title: "Agent thinking", status: "failed", result: (e as Error).message.slice(0, 160), ms: Date.now() - t0 }); return; }
        const fell = out.failed.length > 0 || out.label !== this.chain.primary;
        this.emit({ id, kind: "model", title: out.calls.length ? `Decided: ${out.calls.map((c) => c.name).join(", ")}` : "Agent reply", status: "done", model: out.label, ms: Date.now() - t0, fallbackFrom: fell ? out.failed : undefined, result: out.text ? short(out.text, 400) : undefined });
        if (fell) await this.orch.audit("SYSTEM", "llm.fallback", `agent step served by ${out.label}; failed: ${out.failed.join(" | ") || "primary skipped"}`, null, { label: out.label });
        this.orch.llmServed.push({ task: "agent" as never, label: out.label, attempts: 1, fellBackFrom: out.failed });
        this.history.push(out.content);
        if (!out.calls.length) { if (out.text) this.note("text", out.text, "done", { model: out.label }); return; }
        const responses: Part[] = [];
        for (let i = 0; i < out.calls.length; i++) {
          const c = out.calls[i];
          const r = await this.exec(c);
          if (r === GATE) { this.waiting = { responses, rest: out.calls.slice(i + 1), call: c }; return; }
          responses.push(fr(c.name, r));
        }
        this.history.push({ role: "user", parts: responses });
      }
      this.note("system", "Step limit reached; waiting for the PM", "failed");
    } finally { this.busy = false; }
  }

  private async exec(c: Call): Promise<ToolResult> {
    const id = this.emit({ kind: "tool", title: c.name, status: "running", args: short(c.args) });
    const t0 = Date.now();
    let result: ToolResult;
    try { result = await this.tool(c); }
    catch (e) { result = { error: (e as Error).message.slice(0, 300) }; }
    const isErr = result !== GATE && "error" in result;
    const isGate = result === GATE;
    this.emit({ id, kind: isGate ? "gate" : "tool", title: c.name, status: isErr ? "failed" : "done", args: short(c.args), result: isGate ? `Waiting for the PM (${this.orch.pending?.kind})` : short(result, 220), ms: Date.now() - t0, gate: isGate });
    await this.orch.audit("AGENT", `tool.${c.name}`, isGate ? "requested a PM gate" : isErr ? `tool error: ${(result as { error: string }).error}` : `called ${c.name}`, c.args, isGate ? { gate: this.orch.pending?.kind } : result);
    return result;
  }

  private async tool({ name, args }: Call): Promise<ToolResult> {
    const o = this.orch;
    const entry = o.d.entryTick;
    const curve = curveFromTick(entry);
    switch (name) {
      case "get_market_snapshot": return { date: entry.date, sofr2y: curve[2], sofr10y: curve[10], spread2s10sBp: spread2s10s(curve), levels: entry.values };
      case "price_curve": { const t = z.number().int().min(1).max(30).parse(Number(args.tenor_years)); return { tenor: t, parRatePct: round(interpPar(curve, t), 4), annuity: round(annuity(curve, t), 4), dv01PerMm: round(1_000_000 * annuity(curve, t) * 1e-4, 2) }; }
      case "compute_dv01_weights": {
        const [s, l, d] = [Number(args.short_tenor), Number(args.long_tenor), Number(args.target_dv01)];
        const ns = notionalForDv01(curve, s, d), nl = notionalForDv01(curve, l, d);
        return { shortNotional: ns, longNotional: nl, shortDv01: legDv01(curve, { tenorYears: s, notional: ns, payReceive: "RECEIVE_FIXED" }), longDv01: legDv01(curve, { tenorYears: l, notional: nl, payReceive: "PAY_FIXED" }) };
      }
      case "search_memory": { const h = await o.d.memory.recall(String(args.query ?? "")); return { hits: h.slice(0, 5).map((x) => x.text), trust: o.d.memory.trust, count: h.length }; }
      case "build_ticket": {
        const idea = IntakeResult.parse({ kind: "idea", template: args.template, direction: args.direction, tenorsYears: args.tenors_years, targetDv01: args.target_dv01, clearingVenue: args.clearing_venue ?? "LCH", counterparty: args.counterparty ?? null, thesisText: args.thesis_text });
        if (idea.kind !== "idea") throw new Error("not an idea");
        if (idea.tenorsYears.length < 2) throw new Error("this scaffold builds two-leg curve trades; provide two tenors");
        const tradeDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(args.trade_date);
        const t = await o.ticketFromIdea(idea, tradeDate);
        return { ticketId: t.ticketId, legs: t.legs.map((l) => ({ id: l.legId, side: l.payReceive, tenor: l.tenorYears, notional: l.notional, dv01: l.dv01, fixedRate: l.fixedRate, effective: l.effective })), defaults: t.defaultsApplied };
      }
      case "validate_ticket": {
        if (!o.draft) throw new Error("no draft ticket; call build_ticket first");
        const v = o.d.oms.validate(o.draft);
        return v.ok ? { ok: true } : { ok: false, errors: v.errors };
      }
      case "fix_ticket": {
        if (!o.draft) throw new Error("no draft ticket");
        const v = o.d.oms.validate(o.draft);
        if (v.ok) return { ok: true, changes: [], note: "nothing to fix" };
        const f = autoFix(o.draft, v.errors);
        o.draft = f.ticket;
        await o.audit("AGENT", "ticket.autofix", f.changes.join("; "), v.errors, f.ticket.legs.map((l) => l.effective));
        return { changes: f.changes, unresolved: f.unresolved };
      }
      case "request_pm_confirmation_to_book": {
        if (!o.draft) throw new Error("no draft ticket");
        const v = o.d.oms.validate(o.draft);
        if (!v.ok) return { error: "ticket fails validation; run fix_ticket / validate_ticket first", errors: v.errors };
        o.gate("CONFIRM_TICKET", o.draft);
        return GATE;
      }
      case "build_monitoring_plan": {
        if (!o.trade) throw new Error("trade is not booked yet");
        let raw: unknown;
        try { raw = JSON.parse(stripFence(String(args.plan_json))); } catch (e) { return { error: `plan_json is not valid JSON: ${(e as Error).message}` }; }
        const p = MonitoringPlan.safeParse(raw);
        if (!p.success) return { error: p.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
        o.proposed = await o.reweightedPlan(p.data, 0, null);
        return { ok: true, weights: o.proposed.weightChanges, missingSeries: p.data.missingSeries };
      }
      case "request_pm_plan_approval": {
        if (!o.proposed) return { error: "no proposed plan; call build_monitoring_plan first" };
        o.gate("APPROVE_PLAN", o.proposed);
        return GATE;
      }
      case "evaluate_thesis_health": {
        if (!o.plan || !o.monitor) return { error: "no active plan" };
        const last = o.alerts[o.alerts.length - 1];
        return { health: o.monitor.health, pillars: o.monitor.pillars, broken: Object.entries(o.monitor.pillars).filter(([, s]) => s === "BROKEN").map(([k]) => k), pnlUsd: last?.pnlUsd, dv01: last?.dv01, alerts: o.alerts.slice(-4).map((a) => ({ day: a.day, sev: a.severity, msg: a.message.slice(0, 120), evidence: a.evidence.slice(0, 2).map((e) => e.text.slice(0, 100)) })) };
      }
      case "mongo_find": {
        const col = z.enum(["trades", "plans", "observations", "alerts", "audit", "news", "lessons", "resolutions", "notes"]).parse(args.collection);
        const f = args.filter_json ? JSON.parse(String(args.filter_json)) : {};
        const rows = await o.d.repo.find(col, f);
        return { count: rows.length, rows: rows.slice(0, 5).map((r) => JSON.parse(JSON.stringify(r, (k, v) => (k === "embedding" ? undefined : v)))) };
      }
      case "mongo_note": { await o.d.repo.insert("notes", { tradeId: o.trade?.tradeId ?? null, text: String(args.text).slice(0, 500), ts: o.d.now() }); return { ok: true }; }
      case "write_audit": { await o.audit("AGENT", String(args.action).slice(0, 60), String(args.rationale).slice(0, 400), null, null); return { ok: true }; }
      case "request_unwind_confirmation": {
        if (o.trade?.status !== "BOOKED" && o.trade?.status !== "AFFIRMED") return { error: "no live trade to unwind" };
        if (!o.lastTick) return { error: "no market data yet" };
        await o.openUnwindGate();
        return GATE;
      }
      case "write_post_mortem": {
        const f = o.facts;
        if (!f || o.trade?.status !== "TERMINATED") return { error: "trade is not unwound yet" };
        const text = String(args.text ?? "");
        try { assertNumbersSourced(text, f.allowed, o.trade.tradeId); }
        catch (e) {
          if (++this.pmTries < 2) return { error: (e as Error).message + ". Rewrite quoting only the numbers in FACTS.", facts: f.facts };
          return this.writePm(`SIMULATED. ${o.trade.tradeId} closed on the PM's instruction. ${f.facts} ${f.qualitative}`, "Deterministic fallback post-mortem after unsourced numbers");
        }
        return this.writePm(text, "Agent-written post-mortem; numbers verified against pricer facts");
      }
      case "write_lesson": return this.writeLesson();
      default: return { error: `unknown tool ${name}` };
    }
  }

  private async writePm(text: string, why: string) {
    this.orch.postMortem = text;
    await this.orch.audit("AGENT", "postmortem.write", why, { facts: this.orch.facts?.facts }, text);
    return { ok: true, words: text.split(/\s+/).length };
  }
  private async writeLesson() {
    const l = this.orch.deriveLesson();
    await this.orch.d.memory.writeLesson(l, this.orch.d.now());
    this.lessonWritten = true;
    await this.orch.audit("AGENT", "memory.lesson", "Lesson written; indicator trust updated", l, this.orch.d.memory.trust);
    return { ok: true, lesson: l.text, trust: this.orch.d.memory.trust };
  }

  /* ---- PM gate completions (all state changes run here, in code) ---- */
  async confirmTicket(gateId: string) {
    const o = this.orch;
    const ticket = o.take(gateId, "CONFIRM_TICKET").payload as Parameters<Orchestrator["bookTicket"]>[0];
    await o.audit("PM", "gate1.confirm", "PM confirmed ticket", { ticketId: ticket.ticketId }, "confirmed");
    this.note("gate", "Gate 1: PM confirmed ticket", "done");
    const b = await o.bookTicket(ticket);
    if ("needsPm" in b) return this.resume({ status: "needs_pm", errors: b.needsPm });
    await this.resume({ status: "booked", tradeId: b.trade.tradeId, effectiveDates: b.trade.ticket.legs.map((l) => l.effective), reviewDate: addDaysStr(b.trade.ticket.tradeDate, 30) });
  }
  async approvePlan(gateId: string, edited?: unknown) {
    await this.orch.approvePlan(gateId, edited);
    this.note("gate", edited ? "Gate 2: PM edited and approved plan" : "Gate 2: PM approved plan", "done");
    await this.resume({ status: "approved", edited: !!edited });
  }
  async pmReply(gateId: string, text: string) {
    const o = this.orch;
    const g = o.take(gateId, "DECIDE_ALERT");
    await o.audit("PM", "gate3.decide", `PM replied "${text}"`, { alertId: (g.payload as { alertId: string }).alertId }, null);
    this.note("gate", `Gate 3: PM replied "${text}"`, "done");
    await this.send({ event: "pm_reply", text });
    // safety net: the PM clearly asked to unwind but the model did not request it
    if (/take it off|unwind|close it|get out/i.test(text) && !o.pending && o.trade?.status === "BOOKED") {
      await o.audit("SYSTEM", "safety_net.unwind", "PM asked to unwind; agent did not request it, so code opened the unwind gate", null, null);
      this.note("system", "Safety net: code opened the unwind confirmation", "done");
      await o.openUnwindGate();
    }
  }
  async confirmUnwind(gateId: string) {
    const o = this.orch;
    const g = o.take(gateId, "CONFIRM_UNWIND");
    const p = g.payload as { realizedPnlEstimate: number; exitTick: Parameters<Orchestrator["terminateAndFacts"]>[0]["exitTick"] };
    await o.audit("PM", "unwind.confirm", "PM confirmed offsetting unwind", null, p.realizedPnlEstimate);
    this.note("gate", "PM confirmed unwind", "done");
    const f = await o.terminateAndFacts(p);
    this.pmTries = 0;
    await this.resume({ status: "unwound", facts: f.facts, qualitative: f.qualitative });
    // safety nets so the demo always ends with a post-mortem and a lesson
    if (!o.postMortem) { await this.writePm(`SIMULATED. ${o.trade!.tradeId} closed on the PM's instruction. ${f.facts} ${f.qualitative}`, "Safety net: deterministic post-mortem"); this.note("system", "Safety net: deterministic post-mortem", "done"); }
    if (!this.lessonWritten) { await this.writeLesson(); this.note("system", "Safety net: lesson written by code", "done"); }
  }
  /** Replay hit a CRITICAL alert: let the agent look at it and suggest (the gate is already open in code). */
  async onAlert(alert: unknown) { await this.send({ event: "alert", alert }); }
}

const addDaysStr = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/**
 * The orchestrator is the ONLY path from the PM to anything that changes state. Gates live here:
 *   Gate 1 confirm ticket -> book; Gate 2 approve plan -> monitor; Gate 3 decide alert -> (confirm unwind) -> unwind.
 * The agent proposes; a state-changing call without the matching pending gate id throws.
 */
import { addYears, naiveSpot, addDays } from "./calendar";
import { interpPar, round, spread2s10s } from "./curve";
import { autoFix, MockOms, type BookedTrade } from "./booking";
import { callStructured, promptHash, type LlmClient, type LlmTask } from "./llm";
import type { z } from "zod";
import { INTAKE_SYSTEM, PM_REPLY_SYSTEM, POST_MORTEM_SYSTEM, THESIS_SYSTEM } from "./prompts";
import type { ComputeRunner } from "./compute";
import type { Repo } from "./store";
import { AgentMemory, Lesson } from "./memory";
import { IntakeResult, MonitoringPlan, PmAction, PostMortem, Ticket, type Alert } from "./schemas";
import { curveFromTick, initMonitor, monitorTick, mockScorer, type MonitorState, type PricedLeg, type SentimentScorer } from "./monitor";
import type { Headline, Tick } from "../fixtures/scenarioA";

export type GateKind = "CONFIRM_TICKET" | "APPROVE_PLAN" | "DECIDE_ALERT" | "CONFIRM_UNWIND";
export interface Gate { gateId: string; kind: GateKind; payload: unknown }

const CONVENTIONS = { dayCount: "ACT/360", payFreq: "1Y", bdc: "MODFOLLOWING", calendar: "USNY", resetLagDays: 2 } as const;

export class Orchestrator {
  pending: Gate | null = null;
  trade: BookedTrade | null = null;
  plan: MonitoringPlan | null = null;
  legs: PricedLeg[] = [];
  monitor: MonitorState | null = null;
  alerts: Alert[] = [];
  postMortem: string | null = null;
  private gateSeq = 0;
  /** Which model actually served each LLM call (after retries and fallbacks). */
  llmServed: { task: LlmTask; label: string; attempts: number; fellBackFrom: string[] }[] = [];

  /** Try the primary client (which retries 429/503 itself), then each fallback; every attempt is Zod-validated. Never crashes the demo until the chain is exhausted. */
  private async call<T extends z.ZodTypeAny>(task: LlmTask, schema: T, system: string, user: string) {
    const chain = [this.d.llm, ...(this.d.llmFallbacks ?? [])];
    const failed: string[] = [];
    let lastErr: unknown;
    for (const client of chain) {
      const label = client.label ?? "llm";
      try {
        const r = await callStructured(client, task, schema, system, user);
        this.llmServed.push({ task, label, attempts: r.attempts, fellBackFrom: failed });
        if (failed.length) await this.audit("SYSTEM", "llm.fallback", `${task}: ${failed.join(", ")} failed, served by ${label}`, { task }, { label });
        return r;
      } catch (e) {
        failed.push(`${label} (${(e as Error).message.slice(0, 90)})`);
        lastErr = e;
      }
    }
    throw lastErr;
  }

  constructor(
    private d: {
      llm: LlmClient; llmFallbacks?: LlmClient[]; repo: Repo; oms: MockOms; compute: ComputeRunner; memory: AgentMemory;
      entryTick: Tick; headlines: Headline[]; scorer?: SentimentScorer; now: () => string;
    },
  ) {}

  private gate(kind: GateKind, payload: unknown): Gate {
    this.pending = { gateId: `G${++this.gateSeq}-${kind}`, kind, payload };
    return this.pending;
  }
  private take(gateId: string, kind: GateKind) {
    if (!this.pending || this.pending.gateId !== gateId || this.pending.kind !== kind) throw new Error(`no pending ${kind} gate ${gateId}: PM confirmation required`);
    const g = this.pending; this.pending = null; return g;
  }
  private audit(actor: "PM" | "AGENT" | "SYSTEM", action: string, rationale: string, inputs: unknown, result: unknown, ph: string | null = null) {
    return this.d.repo.appendAudit({ tradeId: this.trade?.tradeId ?? null, ts: this.d.now(), actor, action, inputs, promptHash: ph, rationale, result });
  }

  /** Stage 1-2: free text -> ticket preview (Gate 1) or one bundled clarifying question. */
  async intake(text: string, tradeDate: string) {
    const r = await this.call("intake", IntakeResult, INTAKE_SYSTEM, text);
    await this.audit("AGENT", "intake.parse", "Parsed PM free text into a trade idea", { text }, r.value, r.promptHash);
    if (r.value.kind === "clarify") return { kind: "clarify" as const, question: r.value.question };
    const idea = r.value;
    const curve = curveFromTick(this.d.entryTick);
    const [shortT, longT] = idea.tenorsYears;
    const legsN = await this.d.compute.run<{ short: PricedLeg; long: PricedLeg }>("steepener_legs", { curve, shortT, longT, targetDv01: idea.targetDv01 });
    const effective = naiveSpot(tradeDate); // T+2 weekdays; holiday adjustment is left to validation (Scenario B)
    const legs = await Promise.all(
      [legsN.short, legsN.long].map(async (l, i) => ({
        legId: `L${i + 1}`, product: "IRS_SOFR" as const, payReceive: l.payReceive, tenorYears: l.tenorYears, notional: l.notional,
        fixedRate: round(interpPar(curve, l.tenorYears), 4), index: "SOFR" as const, effective, maturity: addYears(effective, l.tenorYears), ...CONVENTIONS,
        dv01: await this.d.compute.run<number>("dv01", { curve, legs: [l] }),
      })),
    );
    const ticket = Ticket.parse({
      ticketId: `TK-${tradeDate}`, template: idea.template, direction: idea.direction, targetDv01: idea.targetDv01, dv01Neutral: true, tradeDate,
      counterparty: idea.counterparty, clearingVenue: idea.clearingVenue, csa: null, legs, thesisText: idea.thesisText,
      defaultsApplied: ["USD", "SOFR", "cleared at LCH", "spot start T+2", "ACT/360 annual", "MODFOLLOWING USNY", "DV01-neutral weighting"],
    });
    await this.audit("AGENT", "ticket.preview", "Built ticket deterministically from template + conventions", idea, ticket);
    return { kind: "gate" as const, gate: this.gate("CONFIRM_TICKET", ticket) };
  }

  /** Gate 1 -> book. Agent fixes auto-fixable validation errors itself and resubmits (Scenario B). */
  async confirmTicket(gateId: string) {
    let ticket = this.take(gateId, "CONFIRM_TICKET").payload as Ticket;
    await this.audit("PM", "gate1.confirm", "PM confirmed ticket", { ticketId: ticket.ticketId }, "confirmed");
    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = this.d.oms.book(ticket, `${ticket.ticketId}-${attempt}`);
      if (res.ok) {
        this.trade = res.trade;
        this.legs = ticket.legs.map((l) => ({ tenorYears: l.tenorYears, notional: l.notional, payReceive: l.payReceive, fixedRate: l.fixedRate! }));
        await this.d.repo.insert("trades", { ...res.trade });
        await this.audit("SYSTEM", "oms.book", "Package booked atomically", { attempt }, { tradeId: res.trade.tradeId, status: res.trade.status });
        return { trade: res.trade, gate: await this.proposePlan() };
      }
      await this.audit("SYSTEM", "oms.reject", "Booking validation failed", { attempt }, res.errors);
      const fix = autoFix(ticket, res.errors);
      if (fix.unresolved.length) return { needsPm: fix.unresolved };
      ticket = fix.ticket;
      await this.audit("AGENT", "ticket.autofix", fix.changes.join("; "), res.errors, fix.ticket.legs.map((l) => l.effective));
    }
    throw new Error("booking failed after 3 attempts");
  }

  /** Stage 4: thesis -> plan, reweighted by learned trust (self-improvement), then Gate 2. */
  private async proposePlan() {
    const recalled = await this.d.memory.recall(this.trade!.ticket.thesisText);
    const r = await this.call("thesis", MonitoringPlan, THESIS_SYSTEM,
      JSON.stringify({ tradeId: this.trade!.tradeId, thesis: this.trade!.ticket.thesisText, entryLevels: this.d.entryTick.values, lessons: recalled.map((h) => h.text), reviewDate: addDays(this.trade!.ticket.tradeDate, 30) }));
    const { pillars, changes } = await import("./memory").then((m) => m.reweightPillars(r.value.pillars, this.d.memory.trust));
    const plan = MonitoringPlan.parse({ ...r.value, pillars });
    await this.audit("AGENT", "plan.propose", "Decomposed thesis; weights adjusted by learned indicator trust", { recalled: recalled.length }, { plan, weightChanges: changes }, r.promptHash);
    return this.gate("APPROVE_PLAN", { plan, weightChanges: changes });
  }

  async approvePlan(gateId: string, edited?: unknown) {
    const g = this.take(gateId, "APPROVE_PLAN");
    this.plan = MonitoringPlan.parse(edited ?? (g.payload as { plan: unknown }).plan);
    this.monitor = initMonitor(this.plan, spread2s10s(curveFromTick(this.d.entryTick)));
    await this.d.repo.upsert("plans", "tradeId", this.trade!.tradeId, { ...this.plan });
    await this.audit("PM", "gate2.approve", edited ? "PM edited and approved plan" : "PM approved plan", null, this.plan);
  }

  /** Stage 5: one replay tick. CRITICAL alerts open Gate 3. */
  async tick(t: Tick) {
    if (!this.plan || !this.monitor || this.trade?.status === "TERMINATED") return [];
    const res = await monitorTick({ tradeId: this.trade!.tradeId, plan: this.plan, state: this.monitor, tick: t, legs: this.legs, headlines: this.d.headlines, scorer: this.d.scorer ?? mockScorer });
    this.monitor = res.state;
    for (const o of res.observations) await this.d.repo.insert("observations", o);
    for (const a of res.alerts) {
      this.alerts.push(a);
      await this.d.repo.insert("alerts", { ...a });
      await this.audit("AGENT", "alert.fire", a.message, { day: t.day }, { severity: a.severity, suggested: a.suggestedAction });
    }
    const crit = res.alerts.find((a) => a.severity === "CRITICAL");
    if (crit && !this.pending) this.gate("DECIDE_ALERT", crit);
    return res.alerts;
  }

  /** Gate 3: PM natural-language reply -> action. Deterministic parse first; LLM only if no pattern matches. */
  async decideAlert(gateId: string, reply: string, exitTick: Tick) {
    const g = this.take(gateId, "DECIDE_ALERT");
    const t = reply.toLowerCase();
    let action: PmAction | null =
      /take it off|unwind|close it|get out/.test(t) ? { action: "UNWIND" } : /^hold\b/.test(t) ? { action: "HOLD" } : /cut half|halve/.test(t) ? { action: "REDUCE", fraction: 0.5 } : null;
    let ph: string | null = null;
    if (!action) { const r = await this.call("pm_reply", PmAction, PM_REPLY_SYSTEM, reply); action = r.value; ph = r.promptHash; }
    await this.audit("PM", "gate3.decide", `PM replied "${reply}"`, { alertId: (g.payload as Alert).alertId }, action, ph);
    if (action.action !== "UNWIND") return { action };
    const curve = curveFromTick(exitTick);
    const realized = await this.d.compute.run<number>("price", { curve, legs: this.legs });
    const offset = this.legs.map((l) => ({ ...l, payReceive: l.payReceive === "PAY_FIXED" ? "RECEIVE_FIXED" : "PAY_FIXED", fixedRate: round(interpPar(curve, l.tenorYears), 4) }));
    return { action, gate: this.gate("CONFIRM_UNWIND", { method: "OFFSET", offset, realizedPnlEstimate: realized, exitTick }) };
  }

  /** Confirm unwind -> book offset, terminate, stop monitoring, post-mortem, lesson + trust update. */
  async confirmUnwind(gateId: string) {
    const g = this.take(gateId, "CONFIRM_UNWIND");
    const p = g.payload as { realizedPnlEstimate: number; exitTick: Tick };
    await this.audit("PM", "unwind.confirm", "PM confirmed offsetting unwind", null, p.realizedPnlEstimate);
    this.d.oms.terminate(this.trade!.tradeId, "OFFSET");
    await this.audit("SYSTEM", "oms.terminate", "Offset booked; original terminated", null, { status: "TERMINATED" });
    const entry = spread2s10s(curveFromTick(this.d.entryTick));
    const exit = spread2s10s(curveFromTick(p.exitTick));
    const allowed = [round(entry, 1), round(exit, 1), round(exit - entry, 1), Math.round(p.realizedPnlEstimate)];
    const facts = `Entry 2s10s ${allowed[0]}bp, exit ${allowed[1]}bp (${allowed[2]}bp); realized P&L $${allowed[3]}.`;
    const broken = this.plan!.pillars.filter((p) => this.monitor!.pillars[p.pillarId] === "BROKEN").map((p) => p.pillarId);
    const held = this.plan!.pillars.filter((p) => this.monitor!.pillars[p.pillarId] !== "BROKEN").map((p) => p.pillarId);
    const qualitative = `Broke: ${broken.join(", ") || "none"}. Held: ${held.join(", ") || "none"}.`;
    let pmText: string, pmHash: string | null = null, pmWhy = "Post-mortem from pricer/observation facts only";
    try {
      const r = await this.call("post_mortem", PostMortem, POST_MORTEM_SYSTEM, `TRADE: ${this.trade!.tradeId}\nFACTS: ${facts}\nQUALITATIVE: ${qualitative}`);
      assertNumbersSourced(r.value.text, allowed, this.trade!.tradeId);
      pmText = r.value.text; pmHash = r.promptHash;
    } catch (e) {
      // guardrail or model failure: fall back to a deterministic template that only uses sourced numbers
      pmText = `SIMULATED. ${this.trade!.tradeId} 2s10s steepener closed on the PM's instruction. ${facts} ${qualitative}`;
      pmWhy = `Deterministic fallback post-mortem (${(e as Error).message.slice(0, 100)})`;
    }
    this.postMortem = pmText;
    await this.audit("AGENT", "postmortem.write", pmWhy, { facts }, pmText, pmHash);
    const lesson = this.deriveLesson();
    await this.d.memory.writeLesson(lesson, this.d.now());
    await this.audit("AGENT", "memory.lesson", "Lesson written; indicator trust updated", lesson, this.d.memory.trust);
    return { postMortem: pmText, lesson, trust: this.d.memory.trust };
  }

  /** Deterministic lesson: indicators that broke first get +1, later breaks +0.5, never-broke on a losing trade -0.5. */
  deriveLesson(): Lesson {
    const brokeDay: Record<string, number> = {};
    for (const a of this.alerts) for (const p of this.plan!.pillars) if (a.pillarId === p.pillarId && a.message.endsWith("BROKEN"))
      for (const i of p.indicators) if (this.monitor!.indicators[i.indicatorId].broken) brokeDay[i.catalogKey ?? `sentiment:${i.query}`] ??= a.day;
    const first = Math.min(...Object.values(brokeDay));
    const outcomes: Record<string, number> = {};
    for (const p of this.plan!.pillars) for (const i of p.indicators) {
      const k = i.catalogKey ?? `sentiment:${i.query}`;
      outcomes[k] = brokeDay[k] === undefined ? -0.5 : brokeDay[k] === first ? 1 : 0.5;
    }
    const lead = Object.entries(outcomes).filter(([, v]) => v === 1).map(([k]) => k);
    return Lesson.parse({
      lessonId: `LS-${this.trade!.tradeId}`, scope: "agent", ownerId: this.d.memory.ids.agentId, tradeId: this.trade!.tradeId, createdAt: this.d.now(),
      text: `On a 2s10s steepener, ${lead.join(", ")} broke first and led the thesis break; trust them more next time.`, indicatorOutcomes: outcomes, evidenceCount: 1,
    });
  }
}

/** Guardrail: no number in a post-mortem that did not come from the pricer or an observation row. */
export function assertNumbersSourced(text: string, allowed: number[], tradeId: string) {
  const cleaned = text.replace(tradeId, "").replace(/\b[PI]\d-[\w-]+/g, "").replace(/\d+[sy](?=\d|\b)/g, "").replace(/\b(?:19|20)\d\d-\d\d-\d\d\b/g, "");
  const nums = (cleaned.match(/-?\$?\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/[$,]/g, "")));
  const bad = nums.filter((n) => !allowed.some((a) => Math.abs(a - n) < 1e-6));
  if (bad.length) throw new Error(`post-mortem quotes unsourced numbers: ${bad.join(", ")}`);
}

export { promptHash };

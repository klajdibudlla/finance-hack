import { isBusinessDay, rollFollowing, addYears } from "./calendar";
import { ROUND_LOT } from "./risk";
import { Ticket, type Leg } from "./schemas";

/**
 * Mock OTC booking system (in-process, own API). Behaves like a real one: atomic multi-leg packages,
 * per-leg conventions, validation errors with machine-readable codes, status lifecycle, idempotency keys.
 */
export type TradeStatus = "DRAFT" | "VALIDATED" | "BOOKED" | "AFFIRMED" | "TERMINATED";
export type ValidationCode =
  | "MISSING_COUNTERPARTY"
  | "MISSING_CSA"
  | "CALENDAR_MISMATCH"
  | "NOT_ROUND_LOT"
  | "EFFECTIVE_ON_HOLIDAY"
  | "DV01_NOT_NEUTRAL";
export interface ValidationError {
  code: ValidationCode;
  legId?: string;
  message: string;
  autoFixable: boolean;
}

export const DV01_NEUTRAL_TOLERANCE = 0.02; // 2% of the larger leg

export function validatePackage(input: unknown): { ok: true } | { ok: false; errors: ValidationError[] } {
  const t = Ticket.parse(input);
  const errors: ValidationError[] = [];
  if (t.clearingVenue === "BILATERAL") {
    if (!t.counterparty) errors.push({ code: "MISSING_COUNTERPARTY", message: "Bilateral trades need a counterparty", autoFixable: false });
    if (!t.csa) errors.push({ code: "MISSING_CSA", message: "Bilateral trades need a CSA", autoFixable: false });
  }
  const cals = new Set(t.legs.map((l) => l.calendar));
  if (cals.size > 1) errors.push({ code: "CALENDAR_MISMATCH", message: `Legs use different calendars: ${[...cals].join(", ")}`, autoFixable: true });
  for (const l of t.legs) {
    if (l.notional % ROUND_LOT !== 0)
      errors.push({ code: "NOT_ROUND_LOT", legId: l.legId, message: `Notional ${l.notional} is not a multiple of ${ROUND_LOT}`, autoFixable: true });
    if (!isBusinessDay(l.effective, l.calendar))
      errors.push({ code: "EFFECTIVE_ON_HOLIDAY", legId: l.legId, message: `Effective date ${l.effective} is not a ${l.calendar} business day`, autoFixable: true });
  }
  if (t.dv01Neutral && t.legs.length === 2) {
    const [a, b] = t.legs.map((l) => Math.abs(l.dv01 ?? NaN));
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) / Math.max(a, b) > DV01_NEUTRAL_TOLERANCE)
      errors.push({ code: "DV01_NOT_NEUTRAL", message: `Leg DV01s ${a} vs ${b} outside ${DV01_NEUTRAL_TOLERANCE * 100}% tolerance`, autoFixable: false });
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

/**
 * Deterministic fixer the agent applies to auto-fixable errors (Scenario B). Non-fixable errors go to the PM.
 * Returns the fixed ticket and a human-readable list of changes for the audit log.
 */
export function autoFix(ticket: Ticket, errors: ValidationError[]): { ticket: Ticket; changes: string[]; unresolved: ValidationError[] } {
  const t: Ticket = structuredClone(ticket);
  const changes: string[] = [];
  const unresolved: ValidationError[] = [];
  for (const e of errors) {
    if (e.code === "EFFECTIVE_ON_HOLIDAY") {
      for (const l of t.legs) {
        if (!isBusinessDay(l.effective, l.calendar)) {
          const rolled = rollFollowing(l.effective, l.calendar);
          changes.push(`${l.legId}: effective ${l.effective} -> ${rolled} (rolled to next ${l.calendar} business day)`);
          l.effective = rolled;
          l.maturity = addYears(rolled, l.tenorYears);
        }
      }
    } else if (e.code === "NOT_ROUND_LOT") {
      const l = t.legs.find((x) => x.legId === e.legId)!;
      const fixed = Math.round(l.notional / ROUND_LOT) * ROUND_LOT;
      changes.push(`${l.legId}: notional ${l.notional} -> ${fixed}`);
      l.notional = fixed;
    } else if (e.code === "CALENDAR_MISMATCH") {
      t.legs.forEach((l) => (l.calendar = t.legs[0].calendar));
      changes.push(`all legs: calendar -> ${t.legs[0].calendar}`);
    } else unresolved.push(e);
  }
  return { ticket: t, changes: [...new Set(changes)], unresolved };
}

export interface BookedTrade {
  tradeId: string;
  packageId: string;
  status: TradeStatus;
  ticket: Ticket;
  history: { status: TradeStatus; at: string }[];
}

export class MockOms {
  private trades = new Map<string, BookedTrade>();
  private idem = new Map<string, string>();
  private seq = 0;
  constructor(private now: () => string = () => new Date().toISOString()) {}

  validate(pkg: unknown) {
    return validatePackage(pkg);
  }

  /** Atomic package booking. Same idempotency key => same trade, never a double-book. */
  book(pkg: unknown, idempotencyKey: string): { ok: true; trade: BookedTrade } | { ok: false; errors: ValidationError[] } {
    const existing = this.idem.get(idempotencyKey);
    if (existing) return { ok: true, trade: this.trades.get(existing)! };
    const v = validatePackage(pkg);
    if (!v.ok) return v;
    const id = ++this.seq;
    const trade: BookedTrade = {
      tradeId: `T-${String(id).padStart(5, "0")}`,
      packageId: `PKG-${String(id).padStart(5, "0")}`,
      status: "BOOKED",
      ticket: Ticket.parse(pkg),
      history: [
        { status: "VALIDATED", at: this.now() },
        { status: "BOOKED", at: this.now() },
      ],
    };
    this.trades.set(trade.tradeId, trade);
    this.idem.set(idempotencyKey, trade.tradeId);
    return { ok: true, trade };
  }

  affirm(tradeId: string) {
    return this.transition(tradeId, "BOOKED", "AFFIRMED");
  }

  amend(tradeId: string, changes: Partial<Pick<Ticket, "counterparty" | "csa">>) {
    const t = this.mustGet(tradeId);
    if (t.status === "TERMINATED") throw new Error("cannot amend a terminated trade");
    Object.assign(t.ticket, changes);
    return t;
  }

  terminate(tradeId: string, method: "OFFSET" | "TERMINATION" | "NOVATION") {
    const t = this.mustGet(tradeId);
    if (t.status !== "BOOKED" && t.status !== "AFFIRMED") throw new Error(`cannot terminate from ${t.status}`);
    if (method === "OFFSET" && t.ticket.clearingVenue === "BILATERAL") throw new Error("offset unwind is for cleared trades");
    t.status = "TERMINATED";
    t.history.push({ status: "TERMINATED", at: this.now() });
    return t;
  }

  get(tradeId: string) {
    return this.trades.get(tradeId) ?? null;
  }

  private mustGet(id: string) {
    const t = this.trades.get(id);
    if (!t) throw new Error(`unknown trade ${id}`);
    return t;
  }
  private transition(id: string, from: TradeStatus, to: TradeStatus) {
    const t = this.mustGet(id);
    if (t.status !== from) throw new Error(`cannot go ${t.status} -> ${to}`);
    t.status = to;
    t.history.push({ status: to, at: this.now() });
    return t;
  }
}

export type { Leg };

import { z } from "zod";
import { CATALOG_KEYS } from "./catalog";

/** Every LLM output and every state write goes through one of these schemas. */

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
export const Calendar = z.enum(["USNY", "GBLO"]);
export const DayCount = z.enum(["ACT/360", "30/360", "ACT/365F"]);
export const PayFreq = z.enum(["1M", "3M", "6M", "1Y"]);
export const Bdc = z.enum(["MODFOLLOWING", "FOLLOWING", "PRECEDING"]);

export const Leg = z.object({
  legId: z.string(),
  product: z.literal("IRS_SOFR"),
  payReceive: z.enum(["PAY_FIXED", "RECEIVE_FIXED"]),
  tenorYears: z.number().int().min(1).max(30),
  notional: z.number().positive(),
  fixedRate: z.number().nullable(), // null = at-market, filled by pricer
  index: z.literal("SOFR"),
  effective: IsoDate,
  maturity: IsoDate,
  dayCount: DayCount,
  payFreq: PayFreq,
  bdc: Bdc,
  calendar: Calendar,
  resetLagDays: z.number().int().min(0).max(5),
  dv01: z.number().optional(), // filled by deterministic pricer, never by the LLM
});
export type Leg = z.infer<typeof Leg>;

export const TradeTemplate = z.enum(["VANILLA_IRS", "CURVE_TRADE", "BUTTERFLY", "SWAPTION", "CAP_FLOOR", "ZC_INFLATION", "XCCY_BASIS"]);

export const Ticket = z.object({
  ticketId: z.string(),
  template: TradeTemplate,
  direction: z.enum(["STEEPENER", "FLATTENER", "PAY", "RECEIVE"]),
  targetDv01: z.number().positive(), // USD per bp, per leg for curve trades
  dv01Neutral: z.boolean(),
  tradeDate: IsoDate,
  counterparty: z.string().nullable(),
  clearingVenue: z.enum(["LCH", "CME", "BILATERAL"]),
  csa: z.string().nullable(),
  legs: z.array(Leg).min(1).max(3),
  defaultsApplied: z.array(z.string()), // shown on the ticket preview so the PM can override
  thesisText: z.string(),
});
export type Ticket = z.infer<typeof Ticket>;

/** What the intake LLM may return: either a ticket idea or ONE bundled clarifying question. */
export const IntakeResult = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("idea"),
    template: TradeTemplate,
    direction: z.enum(["STEEPENER", "FLATTENER", "PAY", "RECEIVE"]),
    tenorsYears: z.array(z.number().int().min(1).max(30)).min(1).max(3),
    targetDv01: z.number().positive(),
    clearingVenue: z.enum(["LCH", "CME", "BILATERAL"]).default("LCH"),
    counterparty: z.string().nullable().default(null),
    thesisText: z.string(),
  }),
  z.object({ kind: z.literal("clarify"), missingFields: z.array(z.string()).min(1), question: z.string() }),
]);
export type IntakeResult = z.infer<typeof IntakeResult>;

export const CatalogKey = z.enum(CATALOG_KEYS);

export const Rule = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("threshold"),
    op: z.enum(["<", "<=", ">", ">="]),
    value: z.number(),
    consecutive: z.number().int().min(1).max(5).default(2), // hysteresis
  }),
  z.object({
    type: z.literal("event"), // fires immediately, no hysteresis
    op: z.enum(["<", "<=", ">", ">="]),
    value: z.number(),
  }),
  z.object({
    type: z.literal("sentiment"),
    breakBelow: z.number().min(-1).max(1), // aggregated score in [-1,1]
    halfLifeDays: z.number().positive().default(3),
  }),
]);
export type Rule = z.infer<typeof Rule>;

export const Indicator = z
  .object({
    indicatorId: z.string(),
    kind: z.enum(["quant", "event", "sentiment"]),
    catalogKey: CatalogKey.nullable(), // quant/event MUST come from the declared catalog
    query: z.string().nullable(), // sentiment search query
    rule: Rule,
    rationale: z.string().min(1),
  })
  .refine((i) => (i.kind === "sentiment" ? i.query !== null : i.catalogKey !== null), {
    message: "quant/event indicators need a catalogKey; sentiment indicators need a query",
  });
export type Indicator = z.infer<typeof Indicator>;

export const PillarStatus = z.enum(["INTACT", "WEAKENING", "BROKEN"]);
export type PillarStatus = z.infer<typeof PillarStatus>;

export const Pillar = z.object({
  pillarId: z.string(),
  statement: z.string().min(1), // falsifiable one-liner
  rationale: z.string().min(1),
  weight: z.number().positive().max(1),
  indicators: z.array(Indicator).min(1).max(4),
  status: PillarStatus.default("INTACT"),
});
export type Pillar = z.infer<typeof Pillar>;

export const Limits = z.object({
  stopLossUsd: z.number().negative(),
  takeProfitUsd: z.number().positive(),
  stopLossBp: z.number().negative(), // on the driving spread
  maxHoldDays: z.number().int().positive(),
  reviewDate: IsoDate,
  rationale: z.string(),
});

export const MonitoringPlan = z
  .object({
    tradeId: z.string(),
    pillars: z.array(Pillar).min(2).max(5),
    limits: Limits,
    missingSeries: z.array(z.string()).default([]), // thesis needs that the catalog can't serve
  })
  .refine((p) => Math.abs(p.pillars.reduce((s, x) => s + x.weight, 0) - 1) < 1e-6, {
    message: "pillar weights must sum to 1",
  })
  .refine(
    (p) => {
      const ids = [...p.pillars.map((x) => x.pillarId), ...p.pillars.flatMap((x) => x.indicators.map((i) => i.indicatorId))];
      return new Set(ids).size === ids.length;
    },
    { message: "pillarId and indicatorId values must be unique" },
  );
export type MonitoringPlan = z.infer<typeof MonitoringPlan>;

export const Evidence = z.object({
  kind: z.enum(["value", "headline"]),
  text: z.string(),
  value: z.number().optional(),
  threshold: z.number().optional(),
  url: z.string().optional(),
  source: z.string().optional(),
});

export const Alert = z.object({
  alertId: z.string(),
  tradeId: z.string(),
  day: z.number().int(),
  date: IsoDate,
  pillarId: z.string().nullable(),
  severity: z.enum(["INFO", "WARN", "CRITICAL"]),
  trigger: z.enum(["PILLAR_STATUS_CHANGE", "RISK_LIMIT", "HEALTH_BELOW_50"]),
  message: z.string(),
  evidence: z.array(Evidence),
  pnlUsd: z.number(),
  dv01: z.number(),
  healthScore: z.number().min(0).max(100),
  suggestedAction: z.enum(["HOLD", "REDUCE", "UNWIND"]),
  suggestionIsSuggestion: z.literal(true),
  pmResponse: z.string().nullable().default(null),
  resolvedAt: z.string().nullable().default(null),
});
export type Alert = z.infer<typeof Alert>;

export const PmAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("HOLD") }),
  z.object({ action: z.literal("REDUCE"), fraction: z.number().gt(0).lt(1) }),
  z.object({ action: z.literal("UNWIND") }),
  z.object({ action: z.literal("TIGHTEN_STOP"), stopLossBp: z.number().negative() }),
]);
export type PmAction = z.infer<typeof PmAction>;

export const AuditEvent = z.object({
  tradeId: z.string().nullable(),
  ts: z.string(),
  actor: z.enum(["PM", "AGENT", "SYSTEM"]),
  action: z.string(),
  inputs: z.unknown(),
  promptHash: z.string().nullable(),
  rationale: z.string().min(1),
  result: z.unknown(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;

export const PostMortem = z.object({
  tradeId: z.string(),
  text: z.string().min(50).max(1500),
  /** Every number quoted must be in this list (sourced from pricer/observations). Checked deterministically. */
  numbersUsed: z.array(z.number()),
});

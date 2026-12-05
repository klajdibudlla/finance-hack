/** Canned, schema-valid LLM outputs for Scenario A (keyless demo + tests). Numbers here are thresholds/weights proposed
 *  by the agent at plan time; the PM approves them at Gate 2. No P&L/DV01 numbers come from here. */
export const INTAKE_A = JSON.stringify({
  kind: "idea",
  template: "CURVE_TRADE",
  direction: "STEEPENER",
  tenorsYears: [2, 10],
  targetDv01: 100000,
  clearingVenue: "LCH",
  counterparty: null,
  thesisText: "Term premium rebuilds as Treasury supply stays heavy and the Fed cuts the front end.",
});

export const plan = (tradeId: string, reviewDate: string) =>
  JSON.stringify({
    tradeId,
    pillars: [
      {
        pillarId: "P1-supply",
        statement: "Treasury supply stays heavy: 10y auctions keep tailing (no stop-through worse than -1.0bp).",
        rationale: "Heavy supply with weak absorption rebuilds term premium at the long end.",
        weight: 0.4,
        indicators: [
          { indicatorId: "I1-tail", kind: "event", catalogKey: "UST_10Y_AUCTION_TAIL", query: null, rule: { type: "event", op: "<", value: -1.0 }, rationale: "A large stop-through means supply is being absorbed easily." },
        ],
      },
      {
        pillarId: "P2-frontend",
        statement: "The front end keeps pricing cuts: 2y minus fed funds stays below -20bp.",
        rationale: "Cuts anchor the 2y lower, steepening the curve.",
        weight: 0.3,
        indicators: [
          { indicatorId: "I2-2yff", kind: "quant", catalogKey: "UST2Y_MINUS_FF", query: null, rule: { type: "threshold", op: ">", value: -20, consecutive: 2 }, rationale: "Above -20bp means cuts are being priced out." },
        ],
      },
      {
        pillarId: "P3-termpremium",
        statement: "Term premium keeps rebuilding: 2s10s stays above 32bp and fiscal-worry chatter stays supportive.",
        rationale: "The trade itself; fiscal worry is the narrative driver.",
        weight: 0.3,
        indicators: [
          { indicatorId: "I3-spread", kind: "quant", catalogKey: "SOFR_2S10S", query: null, rule: { type: "threshold", op: "<", value: 32, consecutive: 2 }, rationale: "8bp below entry is outside noise (1-sigma ~1.2bp/day)." },
          { indicatorId: "I4-fiscal", kind: "sentiment", catalogKey: null, query: "Treasury supply fiscal worries term premium", rule: { type: "sentiment", breakBelow: -0.3, halfLifeDays: 3 }, rationale: "Sustained contradicting headlines mean the narrative has turned." },
        ],
      },
    ],
    limits: { stopLossUsd: -1500000, takeProfitUsd: 2500000, stopLossBp: -15, maxHoldDays: 90, reviewDate, rationale: "15bp stop ~ 1.5x 20-day spread range; 25bp target." },
    missingSeries: ["Treasury term premium model (ACM) is not in the data catalog; using 2s10s and auction tails as proxies."],
  });

export const POST_MORTEM_A = (tradeId: string, facts: string) =>
  JSON.stringify({
    tradeId,
    text: `SIMULATED. ${tradeId} 2s10s steepener closed on the PM's instruction. ${facts} The supply pillar broke first on a strong 10y stop-through while fiscal-worry sentiment turned against the thesis the same week; the front-end cuts pillar held throughout. The CRITICAL alert fired on the shock day, before the spread indicator's hysteresis window completed, so the trade came off ahead of the stop-loss.`,
    numbersUsed: [],
  });

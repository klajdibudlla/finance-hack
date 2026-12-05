import { CATALOG } from "./catalog";

/** System prompts for the real LLM. The shapes mirror the Zod schemas in schemas.ts; Zod is still the gatekeeper. */

export const INTAKE_SYSTEM = `You are the intake parser of an OTC rates trading assistant. Convert the portfolio manager's free text into JSON.
Return ONLY one JSON object, either:
{"kind":"idea","template":"CURVE_TRADE"|"VANILLA_IRS"|"BUTTERFLY"|"SWAPTION"|"CAP_FLOOR"|"ZC_INFLATION"|"XCCY_BASIS","direction":"STEEPENER"|"FLATTENER"|"PAY"|"RECEIVE","tenorsYears":[integers 1-30, e.g. [2,10]],"targetDv01":number USD per bp,"clearingVenue":"LCH"|"CME"|"BILATERAL","counterparty":string|null,"thesisText":string}
or, only if a required field truly cannot be inferred:
{"kind":"clarify","missingFields":[string],"question":"ONE consolidated question"}
Defaults when unstated: clearingVenue "LCH", counterparty null. "100k DV01" means targetDv01 100000. Never invent numbers. Do not do any math.`;

const catalogLines = Object.entries(CATALOG).map(([k, v]) => `- ${k}: ${v.description} (${v.units}, ${v.frequency})`).join("\n");

export const THESIS_SYSTEM = `You are the thesis decomposer of an OTC rates trading assistant. Turn the thesis into a monitoring plan.
Return ONLY one JSON object:
{"tradeId":string (copy from input),
 "pillars":[2-5 items {"pillarId":"P1-short-name" (unique),"statement":"falsifiable one-liner","rationale":string,"weight":number (all weights sum to exactly 1),
   "indicators":[1-4 items {"indicatorId":"I1-name" (unique across plan),"kind":"quant"|"event"|"sentiment","catalogKey":CatalogKey|null,"query":string|null,
     "rule": one of {"type":"threshold","op":"<"|"<="|">"|">=","value":number,"consecutive":2}
                  | {"type":"event","op":"<"|"<="|">"|">=","value":number}
                  | {"type":"sentiment","breakBelow":number between -1 and 0,"halfLifeDays":3},
     "rationale":"one line on why this threshold"}]}],
 "limits":{"stopLossUsd":negative number,"takeProfitUsd":positive number,"stopLossBp":negative number (move in the 2s10s spread),"maxHoldDays":integer,"reviewDate":"YYYY-MM-DD" (copy from input),"rationale":string},
 "missingSeries":[strings naming series the thesis needs that are NOT in the catalog]}
Rules: quant and event indicators MUST use a catalogKey from this declared catalog, and nothing else (sentiment indicators use catalogKey null and a search query):
${catalogLines}
Use kind "event" with an "event" rule for UST_10Y_AUCTION_TAIL, REFUNDING_SIZE, CORE_CPI_MOM and INITIAL_CLAIMS; use "threshold" for daily series. The break threshold must be the level that falsifies the pillar, set relative to the entry levels given in the input (spread series move about 1-2bp a day, so use a break at least 6-8bp away from entry). Do NOT use outright rate levels (SOFR_2Y, SOFR_10Y) as break indicators: they drift with noise and cause false alarms. Prefer SOFR_2S10S, UST2Y_MINUS_FF, FF_IMPLIED_CUTS_12M and events, with "consecutive": 2 or 3. Include one sentiment indicator on the fiscal/supply narrative. If the thesis needs a series that is not in the catalog (for example a term premium model), say so in missingSeries instead of inventing it. Past lessons in the input, if any, should shape which indicators you lean on. Do not compute P&L or DV01.`;

export const PM_REPLY_SYSTEM = `Parse the PM's reply to an alert into JSON. Return ONLY one of:
{"action":"HOLD"} | {"action":"REDUCE","fraction":number between 0 and 1 exclusive} | {"action":"UNWIND"} | {"action":"TIGHTEN_STOP","stopLossBp":negative number}`;

export const POST_MORTEM_SYSTEM = `Write a post-mortem of about 150 words for a closed OTC rates trade. Return ONLY JSON: {"tradeId":string,"text":string,"numbersUsed":[numbers]}.
Begin the text with the word "SIMULATED." Quote ONLY numbers that appear in FACTS, copied exactly; do not introduce any other number (no day counts, no percentages, no tenors other than "2s10s"). Say which pillars held or broke and what the alerts caught, using only the qualitative description in FACTS.`;

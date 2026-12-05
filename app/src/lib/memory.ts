/**
 * Agent memory, designed for the Cognee prize criteria: (1) self-improvement, (2) conflict resolution.
 *
 * - Lessons are stored as text in Cognee (graph recall) AND as structured records the deterministic core can use.
 * - Trust weights per indicator key are re-computed deterministically after every post-mortem; the next plan's pillar
 *   weights are base weights x trust, renormalised (visible "before -> after" in the UI).
 * - Conflicts (signal vs pillar, lesson vs lesson) go through resolve(): a deterministic decision + recorded rationale,
 *   rendered as a card.
 * - Scopes: agent | user | team. The PM can promote a desk lesson to team memory.
 */
import { z } from "zod";

export const MemoryScope = z.enum(["agent", "user", "team"]);
export type MemoryScope = z.infer<typeof MemoryScope>;

export const Lesson = z.object({
  lessonId: z.string(),
  scope: MemoryScope,
  ownerId: z.string(), // agentId, userId or teamId depending on scope
  tradeId: z.string(),
  createdAt: z.string(),
  text: z.string().min(1),
  /** Indicator key (catalog key or "sentiment:<query>") -> signed outcome: +1 led a real break, -1 false alarm / missed. */
  indicatorOutcomes: z.record(z.string(), z.number().min(-1).max(1)),
  evidenceCount: z.number().int().min(1),
  promotedFrom: z.string().nullable().default(null),
});
export type Lesson = z.infer<typeof Lesson>;

export const TrustTable = z.record(z.string(), z.number().min(0.2).max(1.5));
export type TrustTable = z.infer<typeof TrustTable>;

export const ConflictKind = z.enum(["SIGNAL_VS_PILLAR", "LESSON_VS_LESSON"]);
export const ResolutionCard = z.object({
  cardId: z.string(),
  kind: ConflictKind,
  subject: z.string(), // pillarId or indicator key
  sides: z.array(z.object({ label: z.string(), detail: z.string(), weight: z.number() })).length(2),
  winner: z.number().int().min(0).max(1),
  decision: z.string(),
  rationale: z.string().min(1),
  decidedAt: z.string(),
});
export type ResolutionCard = z.infer<typeof ResolutionCard>;

export const TRUST_STEP = 0.15;
const clamp = (x: number) => Math.min(1.5, Math.max(0.2, Math.round(x * 1000) / 1000));

/** Self-improvement step: deterministic, no LLM. */
export function updateTrust(prev: TrustTable, lesson: Lesson): TrustTable {
  const next = { ...prev };
  for (const [k, outcome] of Object.entries(lesson.indicatorOutcomes)) next[k] = clamp((next[k] ?? 1) + TRUST_STEP * outcome);
  return next;
}

/** Re-weight pillars by the mean trust of their indicators, then renormalise to sum to 1. */
export function reweightPillars<P extends { weight: number; indicators: { catalogKey: string | null; query: string | null }[] }>(
  pillars: P[],
  trust: TrustTable,
): { pillars: P[]; changes: { index: number; before: number; after: number }[] } {
  const key = (i: { catalogKey: string | null; query: string | null }) => i.catalogKey ?? `sentiment:${i.query}`;
  const raw = pillars.map((p) => p.weight * (p.indicators.reduce((s, i) => s + (trust[key(i)] ?? 1), 0) / p.indicators.length));
  const total = raw.reduce((s, x) => s + x, 0);
  let after = raw.map((x) => Math.round((x / total) * 1000) / 1000);
  after[after.length - 1] = Math.round((1 - after.slice(0, -1).reduce((s, x) => s + x, 0)) * 1000) / 1000; // exact sum 1
  return {
    pillars: pillars.map((p, i) => ({ ...p, weight: after[i] })),
    changes: pillars.map((p, i) => ({ index: i, before: p.weight, after: after[i] })),
  };
}

/**
 * Conflict: a news/sentiment signal contradicts a pillar whose quant indicators still say INTACT.
 * Rule: quant evidence wins unless >= 2 independent sources contradict AND the sentiment indicator's trust >= quant trust.
 */
export function resolveSignalVsPillar(args: {
  pillarId: string;
  quantStatus: "INTACT" | "WEAKENING" | "BROKEN";
  quantTrust: number;
  sentimentScore: number;
  sentimentTrust: number;
  independentSources: number;
  now: string;
}): ResolutionCard {
  const sentimentWins = args.independentSources >= 2 && args.sentimentTrust >= args.quantTrust && args.sentimentScore < 0;
  return ResolutionCard.parse({
    cardId: `RC-${args.pillarId}-${args.now}`,
    kind: "SIGNAL_VS_PILLAR",
    subject: args.pillarId,
    sides: [
      { label: "Quant indicators", detail: `status ${args.quantStatus}`, weight: args.quantTrust },
      { label: "News/sentiment", detail: `score ${args.sentimentScore} from ${args.independentSources} sources`, weight: args.sentimentTrust },
    ],
    winner: sentimentWins ? 1 : 0,
    decision: sentimentWins ? "Mark pillar WEAKENING on sentiment" : "Keep quant status; log sentiment as watch item",
    rationale: sentimentWins
      ? `${args.independentSources} independent sources contradict the pillar and sentiment trust (${args.sentimentTrust}) >= quant trust (${args.quantTrust}).`
      : `Quant evidence outranks sentiment here (sources=${args.independentSources}, trust ${args.sentimentTrust} vs ${args.quantTrust}).`,
    decidedAt: args.now,
  });
}

/** Conflict: two lessons give opposite outcomes for the same indicator. Team > user > agent scope, then evidence, then recency. */
export function resolveLessonConflict(a: Lesson, b: Lesson, key: string, now: string): ResolutionCard {
  const rank: Record<MemoryScope, number> = { team: 3, user: 2, agent: 1 };
  const score = (l: Lesson) => [rank[l.scope], l.evidenceCount, Date.parse(l.createdAt)] as const;
  const [sa, sb] = [score(a), score(b)];
  let winner = 0;
  for (let i = 0; i < 3; i++) if (sa[i] !== sb[i]) { winner = sa[i] > sb[i] ? 0 : 1; break; }
  const why = sa[0] !== sb[0] ? "broader scope" : sa[1] !== sb[1] ? "more evidence" : "more recent";
  const w = [a, b][winner];
  return ResolutionCard.parse({
    cardId: `RC-${key}-${now}`,
    kind: "LESSON_VS_LESSON",
    subject: key,
    sides: [a, b].map((l) => ({ label: `${l.scope} lesson ${l.lessonId}`, detail: l.text, weight: l.indicatorOutcomes[key] ?? 0 })),
    winner,
    decision: `Use ${w.lessonId} for ${key}`,
    rationale: `${w.lessonId} wins on ${why}.`,
    decidedAt: now,
  });
}

// ---------- Client interface (Cognee Managed Cloud REST, or deterministic mock) ----------

export interface MemoryHit { text: string; dataset: string; score?: number }

export interface CogneeClient {
  /** POST /api/v1/add_text {textData, datasetName} */
  addText(datasetName: string, texts: string[], nodeSet?: string[]): Promise<void>;
  /** POST /api/v1/cognify {datasets, run_in_background} */
  cognify(datasets: string[]): Promise<void>;
  /** POST /api/v1/search {query, search_type, datasets, node_name?} */
  search(query: string, datasets: string[], searchType?: "HYBRID_COMPLETION" | "GRAPH_COMPLETION" | "CHUNKS" | "CHUNKS_LEXICAL"): Promise<MemoryHit[]>;
}

/** Dataset naming = memory scope. */
export const datasetFor = (scope: MemoryScope, ownerId: string) => `otc-${scope}-${ownerId}`;

export class MockCognee implements CogneeClient {
  readonly store = new Map<string, string[]>();
  async addText(datasetName: string, texts: string[]) {
    this.store.set(datasetName, [...(this.store.get(datasetName) ?? []), ...texts]);
  }
  async cognify() {}
  async search(query: string, datasets: string[]) {
    const q = new Set(query.toLowerCase().split(/\W+/).filter(Boolean));
    const hits: MemoryHit[] = [];
    for (const d of datasets)
      for (const t of this.store.get(d) ?? []) {
        const words = t.toLowerCase().split(/\W+/);
        const score = words.filter((w) => q.has(w)).length;
        if (score) hits.push({ text: t, dataset: d, score });
      }
    return hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  }
}

/** Cognee Managed Cloud over hosted REST. Headers per docs.cognee.ai/cognee-cloud/http-api. Unverified against a live tenant. */
export class CogneeCloud implements CogneeClient {
  constructor(private baseUrl: string, private apiKey: string, private tenantId?: string) {}
  private async post(path: string, body: unknown) {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/api/v1${path}`, {
      method: "POST",
      headers: {
        "X-Api-Key": this.apiKey,
        ...(this.tenantId ? { "X-Tenant-Id": this.tenantId } : {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const body = await res.text();
      if (path === "/search" && res.status === 404 && /not found/i.test(body)) return []; // dataset not created yet = no memories
      throw new Error(`cognee ${path} ${res.status}: ${body}`);
    }
    return res.json().catch(() => null);
  }
  async addText(datasetName: string, texts: string[], nodeSet?: string[]) {
    await this.post("/add_text", { textData: texts, datasetName, ...(nodeSet ? { node_set: nodeSet } : {}) });
  }
  async cognify(datasets: string[]) {
    await this.post("/cognify", { datasets, run_in_background: false });
  }
  async search(query: string, datasets: string[], searchType: "HYBRID_COMPLETION" | "GRAPH_COMPLETION" | "CHUNKS" | "CHUNKS_LEXICAL" = "CHUNKS") {
    // Live shape (verified on a tenant): [{dataset_id, dataset_name, search_result: [string | {text,...}]}]
    const out = (await this.post("/search", { query, datasets, search_type: searchType })) as unknown;
    const hits: MemoryHit[] = [];
    for (const group of Array.isArray(out) ? out : []) {
      const g = group as { dataset_name?: string; search_result?: unknown };
      const results = Array.isArray(g.search_result) ? g.search_result : g.search_result == null ? [] : [g.search_result];
      for (const r of results) {
        const text = typeof r === "string" ? r : typeof (r as { text?: unknown })?.text === "string" ? (r as { text: string }).text : JSON.stringify(r);
        hits.push({ text, dataset: g.dataset_name ?? datasets.join(",") });
      }
    }
    return hits;
  }
}

export function cogneeFromEnv(env = process.env): CogneeClient {
  if (env.MEMORY_PROVIDER === "cognee" && env.COGNEE_API_KEY && env.COGNEE_BASE_URL)
    return new CogneeCloud(env.COGNEE_BASE_URL, env.COGNEE_API_KEY, env.COGNEE_TENANT_ID);
  return new MockCognee();
}

/** Memory service: scoping, promotion, and the lesson/trust lifecycle on top of a CogneeClient. */
export class AgentMemory {
  lessons: Lesson[] = [];
  trust: TrustTable = {};
  cards: ResolutionCard[] = [];
  constructor(private client: CogneeClient, readonly ids: { agentId: string; userId: string; teamId: string }) {}

  datasets() {
    return [datasetFor("agent", this.ids.agentId), datasetFor("user", this.ids.userId), datasetFor("team", this.ids.teamId)];
  }

  async writeLesson(lesson: Lesson, now: string) {
    // conflict check against existing lessons on shared indicator keys
    for (const old of this.lessons)
      for (const k of Object.keys(lesson.indicatorOutcomes))
        if (old.indicatorOutcomes[k] !== undefined && Math.sign(old.indicatorOutcomes[k]) !== Math.sign(lesson.indicatorOutcomes[k]))
          this.cards.push(resolveLessonConflict(old, lesson, k, now));
    this.lessons.push(lesson);
    this.trust = updateTrust(this.trust, lesson);
    const ds = datasetFor(lesson.scope, lesson.ownerId);
    await this.remote(() => this.client.addText(ds, [`[lesson ${lesson.lessonId} trade ${lesson.tradeId}] ${lesson.text}`], ["lesson"]).then(() => this.client.cognify([ds])));
  }

  /** Remote memory must never break the trading flow: local lessons/trust are authoritative, Cognee is best-effort. */
  remoteErrors: string[] = [];
  private async remote<T>(fn: () => Promise<T>): Promise<T | null> {
    try { return await fn(); } catch (e) { this.remoteErrors.push((e as Error).message.slice(0, 200)); return null; }
  }

  /** PM-only action: copy a desk lesson into team memory. */
  async promoteToTeam(lessonId: string, now: string) {
    const l = this.lessons.find((x) => x.lessonId === lessonId);
    if (!l) throw new Error(`unknown lesson ${lessonId}`);
    const promoted = Lesson.parse({ ...l, lessonId: `${l.lessonId}-team`, scope: "team", ownerId: this.ids.teamId, createdAt: now, promotedFrom: l.lessonId });
    this.lessons.push(promoted);
    const ds = datasetFor("team", this.ids.teamId);
    await this.remote(() => this.client.addText(ds, [`[team lesson ${promoted.lessonId}] ${promoted.text}`], ["lesson", "team"]).then(() => this.client.cognify([ds])));
    return promoted;
  }

  /** Search each scope separately so a missing dataset (nothing written yet) doesn't fail the others. */
  async recall(query: string): Promise<MemoryHit[]> {
    const per = await Promise.all(this.datasets().map((d) => this.remote(() => this.client.search(query, [d])).then((h) => h ?? [])));
    return per.flat();
  }
}

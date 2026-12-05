/**
 * Repo layer. MongoRepo uses the official Node driver against Atlas (MONGODB_URI). MemoryRepo is the in-process
 * fallback with the same interface, so the demo runs with no keys. Audit log is append-only in both.
 */
import type { MongoClient, Db } from "mongodb";
import { AuditEvent } from "./schemas";
import { cosine, embed, EMBED_DIMS } from "./embed";

export const COLLECTIONS = ["trades", "statuses", "plans", "observations", "alerts", "audit", "news", "lessons", "resolutions", "notes"] as const;
export type Collection = (typeof COLLECTIONS)[number];

export interface NewsDoc { newsId: string; date: string; source: string; url: string; text: string; embedding?: number[] }

export interface Repo {
  insert(col: Exclude<Collection, "audit">, doc: Record<string, unknown>): Promise<void>;
  upsert(col: Exclude<Collection, "audit">, key: string, keyValue: string, doc: Record<string, unknown>): Promise<void>;
  find(col: Collection, filter: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  /** Append-only. There is deliberately no update/delete for audit. */
  appendAudit(ev: AuditEvent): Promise<void>;
  auditFor(tradeId: string | null): Promise<AuditEvent[]>;
  /** News -> pillar matching. Atlas: $vectorSearch on news.embedding. Memory: brute-force cosine. */
  matchNews(pillarStatement: string, k: number, upToDate?: string): Promise<(NewsDoc & { score: number })[]>;
}

const matches = (doc: Record<string, unknown>, f: Record<string, unknown>) => Object.entries(f).every(([k, v]) => doc[k] === v);

export class MemoryRepo implements Repo {
  private data = new Map<Collection, Record<string, unknown>[]>(COLLECTIONS.map((c) => [c, []]));
  async insert(col: Exclude<Collection, "audit">, doc: Record<string, unknown>) {
    const d = col === "news" && !doc.embedding ? { ...doc, embedding: embed(String(doc.text)) } : doc;
    this.data.get(col)!.push(structuredClone(d));
  }
  async upsert(col: Exclude<Collection, "audit">, key: string, keyValue: string, doc: Record<string, unknown>) {
    const arr = this.data.get(col)!;
    const i = arr.findIndex((d) => d[key] === keyValue);
    if (i >= 0) arr[i] = structuredClone({ ...arr[i], ...doc });
    else arr.push(structuredClone({ [key]: keyValue, ...doc }));
  }
  async find(col: Collection, filter: Record<string, unknown>) {
    return this.data.get(col)!.filter((d) => matches(d, filter)).map((d) => structuredClone(d));
  }
  async appendAudit(ev: AuditEvent) {
    this.data.get("audit")!.push(Object.freeze(structuredClone(AuditEvent.parse(ev))) as Record<string, unknown>);
  }
  async auditFor(tradeId: string | null) {
    return (await this.find("audit", tradeId === null ? {} : { tradeId })) as AuditEvent[];
  }
  async matchNews(statement: string, k: number, upToDate?: string) {
    const q = embed(statement);
    return ((await this.find("news", {})) as unknown as NewsDoc[])
      .filter((n) => !upToDate || n.date <= upToDate)
      .map((n) => ({ ...n, score: cosine(q, n.embedding!) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

export class MongoRepo implements Repo {
  private constructor(private client: MongoClient, private db: Db) {}
  static async connect(uri: string, dbName = process.env.MONGODB_DB ?? "otc_assistant") {
    const { MongoClient } = await import("mongodb");
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3500, connectTimeoutMS: 3500, socketTimeoutMS: 10000 });
    await client.connect();
    const repo = new MongoRepo(client, client.db(dbName));
    await repo.ensureIndexes();
    return repo;
  }
  async ensureIndexes() {
    await this.db.collection("audit").createIndex({ tradeId: 1, ts: 1 });
    await this.db.collection("observations").createIndex({ tradeId: 1, indicatorId: 1, date: 1 });
    await this.db.collection("alerts").createIndex({ tradeId: 1, day: 1 });
    // Atlas Vector Search index (Atlas only; ignored if it already exists)
    try {
      await this.db.collection("news").createSearchIndex({
        name: "news_vector",
        type: "vectorSearch",
        definition: { fields: [{ type: "vector", path: "embedding", numDimensions: EMBED_DIMS, similarity: "cosine" }, { type: "filter", path: "date" }] },
      });
    } catch { /* exists or not Atlas */ }
  }
  async insert(col: Exclude<Collection, "audit">, doc: Record<string, unknown>) {
    const d = col === "news" && !doc.embedding ? { ...doc, embedding: embed(String(doc.text)) } : doc;
    await this.db.collection(col).insertOne({ ...d });
  }
  async upsert(col: Exclude<Collection, "audit">, key: string, keyValue: string, doc: Record<string, unknown>) {
    await this.db.collection(col).updateOne({ [key]: keyValue }, { $set: doc }, { upsert: true });
  }
  async find(col: Collection, filter: Record<string, unknown>) {
    return this.db.collection(col).find(filter, { projection: { _id: 0 } }).toArray();
  }
  async appendAudit(ev: AuditEvent) {
    await this.db.collection("audit").insertOne({ ...AuditEvent.parse(ev) });
  }
  async auditFor(tradeId: string | null) {
    return (await this.find("audit", tradeId === null ? {} : { tradeId })) as unknown as AuditEvent[];
  }
  async matchNews(statement: string, k: number, upToDate?: string) {
    return (await this.db
      .collection("news")
      .aggregate([
        { $vectorSearch: { index: "news_vector", path: "embedding", queryVector: embed(statement), numCandidates: 100, limit: k, ...(upToDate ? { filter: { date: { $lte: upToDate } } } : {}) } },
        { $project: { _id: 0, embedding: 0, score: { $meta: "vectorSearchScore" } } },
      ])
      .toArray()) as (NewsDoc & { score: number })[];
  }
  close() {
    return this.client.close();
  }
}

/**
 * Wraps Mongo with an in-memory fallback that heals: if Atlas is unreachable it serves from memory and retries the
 * connection (at most every `retryMs`) on later calls, so a failed connection is never cached forever.
 */
export class ResilientRepo implements Repo {
  private inner: Repo = new MemoryRepo();
  private mongo: MongoRepo | null = null;
  private lastAttempt = 0;
  status = "mongo (connecting)";
  private connecting: Promise<void> | null = null;
  constructor(private uri: string, private retryMs = 60_000) {}

  private mask(m: string) { return m.split(this.uri).join("<URI>").replace(/\/\/[^\s@/]+:[^\s@]+@/g, "//***@").slice(0, 120); }
  async ensure() {
    if (this.mongo) return;
    if (this.connecting) { if (this.lastAttempt) return; return this.connecting; }
    if (this.lastAttempt && Date.now() - this.lastAttempt < this.retryMs) return;
    const first = !this.lastAttempt;
    this.lastAttempt = Date.now();
    this.connecting = this.connectOnce().finally(() => { this.connecting = null; });
    // Only the very first attempt blocks (bounded by the 3.5s driver timeouts); retries run in the background.
    if (first) return this.connecting;
  }
  private async connectOnce() {
    try {
      this.mongo = await MongoRepo.connect(this.uri);
      this.inner = this.mongo;
      this.status = "mongo";
    } catch (e) {
      this.status = `in-memory (mongo failed: ${this.mask((e as Error).message)})`;
    }
  }
  async insert(col: Exclude<Collection, "audit">, doc: Record<string, unknown>) { await this.ensure(); return this.inner.insert(col, doc); }
  async upsert(col: Exclude<Collection, "audit">, key: string, kv: string, doc: Record<string, unknown>) { await this.ensure(); return this.inner.upsert(col, key, kv, doc); }
  async find(col: Collection, f: Record<string, unknown>) { await this.ensure(); return this.inner.find(col, f); }
  async appendAudit(ev: AuditEvent) { await this.ensure(); return this.inner.appendAudit(ev); }
  async auditFor(t: string | null) { await this.ensure(); return this.inner.auditFor(t); }
  async matchNews(st: string, k: number, d?: string) { await this.ensure(); return this.inner.matchNews(st, k, d); }
}

export async function repoFromEnv(env = process.env): Promise<Repo> {
  if (!env.MONGODB_URI) return new MemoryRepo();
  const r = new ResilientRepo(env.MONGODB_URI);
  await r.ensure();
  return r;
}

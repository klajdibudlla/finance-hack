/**
 * Every model call is wrapped in deterministic code: Zod-validate, retry once with the validation error in the
 * prompt, then surface as an error. Prompt hash goes to the audit log. The LLM never produces a number that is
 * used for math; numbers come from the pricer or observation rows.
 */
import { createHash } from "node:crypto";
import type { z } from "zod";

export type LlmTask = "intake" | "thesis" | "sentiment" | "pm_reply" | "post_mortem" | "lesson";

export interface LlmClient {
  /** Human label shown in health/audit, e.g. "gemini:gemini-4-hydrogen" or "mock". */
  readonly label?: string;
  complete(task: LlmTask, system: string, user: string): Promise<string>; // returns raw JSON text
}

export const promptHash = (system: string, user: string) => createHash("sha256").update(system + "\n" + user).digest("hex").slice(0, 16);

export class LlmValidationError extends Error {
  constructor(public task: LlmTask, public issues: string, public raw: string) {
    super(`LLM output for ${task} failed validation twice: ${issues}`);
  }
}

export async function callStructured<T extends z.ZodTypeAny>(
  client: LlmClient,
  task: LlmTask,
  schema: T,
  system: string,
  user: string,
): Promise<{ value: z.infer<T>; promptHash: string; attempts: number }> {
  let prompt = user;
  let lastIssues = "";
  let lastRaw = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    lastRaw = await client.complete(task, system, prompt);
    let json: unknown;
    try {
      json = JSON.parse(lastRaw);
    } catch (e) {
      lastIssues = `not JSON: ${(e as Error).message}`;
      prompt = `${user}\n\nYour previous output was invalid (${lastIssues}). Return ONLY valid JSON.`;
      continue;
    }
    const parsed = schema.safeParse(json);
    if (parsed.success) return { value: parsed.data, promptHash: promptHash(system, prompt), attempts: attempt };
    lastIssues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    prompt = `${user}\n\nYour previous output failed schema validation: ${lastIssues}. Fix it and return ONLY JSON.`;
  }
  throw new LlmValidationError(task, lastIssues, lastRaw);
}

/** xAI Grok over the OpenAI-compatible API. Temperature 0 for parsing/booking tasks. */
export class XaiLlm implements LlmClient {
  get label() { return `xai:${this.model}`; }
  constructor(private apiKey: string, private model = process.env.XAI_MODEL ?? "grok-4", private baseURL = "https://api.x.ai/v1") {}
  async complete(task: LlmTask, system: string, user: string) {
    const { default: OpenAI } = await import("openai");
    const client = new OpenAI({ apiKey: this.apiKey, baseURL: this.baseURL });
    const res = await client.chat.completions.create({
      model: this.model,
      temperature: task === "intake" || task === "pm_reply" ? 0 : 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    });
    return res.choices[0]?.message?.content ?? "";
  }
}

/** Deterministic mock: canned JSON per task, keyed by the scenario. Used for tests and keyless demo. */
export class MockLlm implements LlmClient {
  readonly label = "mock";
  calls: { task: LlmTask; user: string }[] = [];
  constructor(private responses: Partial<Record<LlmTask, string | ((user: string) => string)>>) {}
  async complete(task: LlmTask, _system: string, user: string) {
    this.calls.push({ task, user });
    const r = this.responses[task];
    if (r === undefined) throw new Error(`MockLlm has no response for ${task}`);
    return typeof r === "function" ? r(user) : r;
  }
}

/** Gemini over REST v1beta generateContent (x-goog-api-key). JSON mode via responseMimeType. Retries 429/5xx with backoff. */
export class GeminiLlm implements LlmClient {
  get label() { return `gemini:${this.model}`; }
  constructor(
    private apiKey: string,
    readonly model: string,
    private opts: { retries?: number; timeoutMs?: number; baseDelayMs?: number; endpoint?: string } = {},
  ) {}
  async complete(task: LlmTask, system: string, user: string) {
    const { retries = 2, timeoutMs = 8_000, baseDelayMs = 400, endpoint = "https://generativelanguage.googleapis.com/v1beta" } = this.opts;
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: task === "intake" || task === "pm_reply" ? 0 : 0.2, responseMimeType: "application/json", maxOutputTokens: 4096, ...thinkingConfig(this.model) },
    });
    let lastErr = "";
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        const res = await fetch(`${endpoint}/models/${encodeURIComponent(this.model)}:generateContent`, {
          method: "POST",
          headers: { "x-goog-api-key": this.apiKey, "Content-Type": "application/json" },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) {
          const j = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
          const text = (j.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
          if (!text.trim()) throw new Error("empty response");
          return stripFence(text);
        }
        lastErr = `HTTP ${res.status}`;
        if (![429, 500, 502, 503, 504].includes(res.status)) throw new GeminiFatal(`${this.model} ${lastErr}`);
        const ra = Number(res.headers.get("retry-after"));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 5000) : baseDelayMs * 2 ** attempt);
      } catch (e) {
        if (e instanceof GeminiFatal) throw e;
        lastErr = (e as Error).message;
        if (attempt < retries - 1) await sleep(baseDelayMs * 2 ** attempt);
      }
    }
    throw new Error(`${this.model} unavailable after ${retries} tries (${lastErr})`);
  }
}
class GeminiFatal extends Error {}
/** Lite models accept thinkingLevel 'minimal' (thinkingBudget 0 is rejected); skip it for others. */
export const thinkingConfig = (model: string) => (/lite/i.test(model) ? { thinkingConfig: { thinkingLevel: "minimal" } } : {});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const stripFence = (t: string) => t.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");

export interface LlmChain { primary: LlmClient; fallbacks: LlmClient[] }

/** LLM_PROVIDER=gemini -> Gemini primary model, then fallback model, then the deterministic mock. Never crashes the demo. */
export function llmFromEnv(mock: LlmClient, env: Record<string, string | undefined> = process.env): LlmChain {
  if (env.LLM_PROVIDER === "gemini" && env.GEMINI_API_KEY) {
    const models = [env.GEMINI_MODEL || "gemini-3.5-flash-lite", env.GEMINI_FALLBACK_MODEL].filter((m, i, a): m is string => !!m && a.indexOf(m) === i);
    const [first, ...rest] = models.map((m) => new GeminiLlm(env.GEMINI_API_KEY!, m));
    return { primary: first, fallbacks: [...rest, mock] };
  }
  if (env.LLM_PROVIDER === "xai" && env.XAI_API_KEY) return { primary: new XaiLlm(env.XAI_API_KEY, env.XAI_MODEL), fallbacks: [mock] };
  return { primary: mock, fallbacks: [] };
}

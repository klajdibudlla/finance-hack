/**
 * Every model call is wrapped in deterministic code: Zod-validate, retry once with the validation error in the
 * prompt, then surface as an error. Prompt hash goes to the audit log. The LLM never produces a number that is
 * used for math; numbers come from the pricer or observation rows.
 */
import { createHash } from "node:crypto";
import type { z } from "zod";

export type LlmTask = "intake" | "thesis" | "sentiment" | "pm_reply" | "post_mortem" | "lesson";

export interface LlmClient {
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
  calls: { task: LlmTask; user: string }[] = [];
  constructor(private responses: Partial<Record<LlmTask, string | ((user: string) => string)>>) {}
  async complete(task: LlmTask, _system: string, user: string) {
    this.calls.push({ task, user });
    const r = this.responses[task];
    if (r === undefined) throw new Error(`MockLlm has no response for ${task}`);
    return typeof r === "function" ? r(user) : r;
  }
}

export function llmFromEnv(mock: LlmClient, env = process.env): LlmClient {
  return env.LLM_PROVIDER === "xai" && env.XAI_API_KEY ? new XaiLlm(env.XAI_API_KEY, env.XAI_MODEL) : mock;
}

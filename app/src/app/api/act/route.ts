/** Every PM action streams over SSE: trace events as the agent works, then the final snapshot. Nothing sits silent. */
import { z } from "zod";
import { resetKeepMemory, session, SCENARIO_A } from "@/server/session";
import { snapshot } from "@/server/snapshot";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("intake"), text: z.string().min(1), tradeDate: z.string().default(SCENARIO_A.tradeDate) }),
  z.object({ action: z.literal("confirmTicket"), gateId: z.string() }),
  z.object({ action: z.literal("approvePlan"), gateId: z.string(), plan: z.unknown().optional(), comment: z.string().max(500).optional() }),
  z.object({ action: z.literal("decideAlert"), gateId: z.string(), reply: z.string() }),
  z.object({ action: z.literal("confirmUnwind"), gateId: z.string() }),
  z.object({ action: z.literal("promoteLesson"), lessonId: z.string() }),
  z.object({ action: z.literal("newTrade") }),
]);

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (event: string, data: unknown) => { try { ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* client gone */ } };
      send("open", { ok: true }); // instant feedback
      let unsub = () => {};
      try {
        if (!parsed.success) throw new Error("Invalid request");
        const b = parsed.data;
        let s = await session();
        unsub = s.agent.subscribe((e) => send("trace", e));
        if (b.action === "newTrade") { unsub(); s = await resetKeepMemory(); }
        else if (b.action === "intake") await s.agent.send({ event: "pm_idea", text: b.text, tradeDate: b.tradeDate });
        else if (b.action === "confirmTicket") await s.agent.confirmTicket(b.gateId);
        else if (b.action === "approvePlan") { await s.agent.approvePlan(b.gateId, b.plan); if (b.comment?.trim()) await s.orch.audit("PM", "gate2.comment", b.comment.trim(), null, null); }
        else if (b.action === "decideAlert") await s.agent.pmReply(b.gateId, b.reply);
        else if (b.action === "confirmUnwind") await s.agent.confirmUnwind(b.gateId);
        else if (b.action === "promoteLesson") await s.memory.promoteToTeam(b.lessonId, new Date().toISOString());
        send("snapshot", await snapshot(s));
      } catch (e) {
        send("error", { message: (e as Error).message });
        try { send("snapshot", await snapshot(await session())); } catch { /* ignore */ }
      } finally {
        unsub();
        send("done", {});
        ctrl.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}

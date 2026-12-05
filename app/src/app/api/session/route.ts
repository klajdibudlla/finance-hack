import { NextResponse } from "next/server";
import { z } from "zod";
import { providers, resetKeepMemory, session, SCENARIO_A } from "@/server/session";

export const runtime = "nodejs";
export const maxDuration = 60;
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("intake"), text: z.string().min(1), tradeDate: z.string().default(SCENARIO_A.tradeDate) }),
  z.object({ action: z.literal("confirmTicket"), gateId: z.string() }),
  z.object({ action: z.literal("approvePlan"), gateId: z.string(), plan: z.unknown().optional() }),
  z.object({ action: z.literal("decideAlert"), gateId: z.string(), reply: z.string() }),
  z.object({ action: z.literal("confirmUnwind"), gateId: z.string() }),
  z.object({ action: z.literal("promoteLesson"), lessonId: z.string() }),
  z.object({ action: z.literal("newTrade") }),
]);

export async function GET() {
  const s = await session();
  return NextResponse.json(await snapshot(s));
}

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 });
  const b = parsed.data;
  try {
    let s = await session();
    let result: unknown = null;
    if (b.action === "intake") result = await s.orch.intake(b.text, b.tradeDate);
    else if (b.action === "confirmTicket") result = await s.orch.confirmTicket(b.gateId);
    else if (b.action === "approvePlan") result = await s.orch.approvePlan(b.gateId, b.plan);
    else if (b.action === "decideAlert") result = await s.orch.decideAlert(b.gateId, b.reply, s.ticks[s.day]);
    else if (b.action === "confirmUnwind") result = await s.orch.confirmUnwind(b.gateId);
    else if (b.action === "promoteLesson") result = await s.memory.promoteToTeam(b.lessonId, new Date().toISOString());
    else { s = await resetKeepMemory(); }
    return NextResponse.json({ result, ...(await snapshot(s)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 409 });
  }
}

const o0 = (s: Awaited<ReturnType<typeof session>>) => s.orch.llmServed;

async function snapshot(s: Awaited<ReturnType<typeof session>>) {
  const o = s.orch;
  return {
    providers: providers(), memoryErrors: s.memory.remoteErrors, llmServed: o0(s), day: s.day, pending: o.pending, trade: o.trade, plan: o.plan, monitor: o.monitor, alerts: o.alerts,
    postMortem: o.postMortem, audit: await s.repo.auditFor(null), lessons: s.memory.lessons, trust: s.memory.trust, cards: s.memory.cards,
  };
}

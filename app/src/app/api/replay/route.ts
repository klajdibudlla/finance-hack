/** SSE: advance the replay clock one simulated day per interval until a gate opens or the trade ends. */
import { session } from "@/server/session";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const ms = Number(new URL(req.url).searchParams.get("ms") ?? 350);
  const s = await session();
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (event: string, data: unknown) => ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      while (s.day < s.ticks.length - 1 && !s.orch.pending && s.orch.plan && s.orch.trade?.status !== "TERMINATED") {
        if (req.signal.aborted) break;
        s.day++;
        const t = s.ticks[s.day];
        const alerts = await s.orch.tick(t);
        send("tick", { day: t.day, date: t.date, values: t.values, health: s.orch.monitor?.health, pillars: s.orch.monitor?.pillars, alerts });
        await new Promise((r) => setTimeout(r, ms));
      }
      send("done", { day: s.day, pending: s.orch.pending });
      ctrl.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });
}

import { NextResponse } from "next/server";
import { providers, session } from "@/server/session";
export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";
export async function GET() {
  const s = await session();
  await (s.repo as { ensure?: () => Promise<void> }).ensure?.(); // retry a failed Atlas connection (rate-limited) // resolves provider connections so db/memory status is real, not just "configured"
  return NextResponse.json({ ok: true, simulated: true, providers: providers() });
}

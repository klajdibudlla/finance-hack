import { NextResponse } from "next/server";
import { providers, session } from "@/server/session";
export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";
export async function GET() {
  await session(); // resolves provider connections so db/memory status is real, not just "configured"
  return NextResponse.json({ ok: true, simulated: true, providers: providers() });
}

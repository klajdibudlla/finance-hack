import { NextResponse } from "next/server";
import { providers } from "@/server/session";
export async function GET() {
  return NextResponse.json({ ok: true, simulated: true, providers: providers() });
}

import { NextResponse } from "next/server";
import { session } from "@/server/session";
import { snapshot } from "@/server/snapshot";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await snapshot(await session()));
}

import { NextResponse } from "next/server";
import { buildHealth } from "@/lib/leads/health";
import { createRuntime } from "@/lib/leads/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Operational check only. The body lists configuration state and never secrets or customer data.
export async function GET() {
  const leadRuntime = await createRuntime();
  const report = await buildHealth(leadRuntime);
  return NextResponse.json(report.body, { status: report.httpStatus });
}

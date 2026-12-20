import { NextResponse } from "next/server";
import { createRuntime } from "@/lib/leads/runtime";
import { handleQuotePost } from "@/lib/leads/submit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Saves the estimate before responding. HTTP 200 is returned only after
// persistent storage accepts the lead. Notification and Jobber sync can fail
// without hiding a lead that was already stored.
export async function POST(request: Request) {
  const leadRuntime = await createRuntime();
  const result = await handleQuotePost(request, leadRuntime);
  return NextResponse.json(result.body, { status: result.status });
}

import { NextResponse } from "next/server";

// Phase 1 revenue-protection hotfix. The public estimate form is temporarily
// disabled, so this route must not accept a lead or forward it to Zapier.
// Every POST returns 503 — never HTTP 200 { ok: true } — so a cached copy of
// the old form cannot show a false "Request received!" confirmation.
// Restore the previous handler by reverting this commit, or roll production
// back to 002f23fd. See PHASE1_ROLLBACK.md.
const UNAVAILABLE = {
  ok: false as const,
  error: "Online estimate form is temporarily unavailable. Please call or text (985) 224-7888.",
};

export async function POST() {
  return NextResponse.json(UNAVAILABLE, {
    status: 503,
    headers: { "Cache-Control": "no-store" },
  });
}

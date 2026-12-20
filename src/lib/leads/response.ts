import type { QuoteResponseBody } from "./types";

const LEAD_ID_PATTERN = /^WEB-\d{8}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

export type QuoteUiResult =
  | { outcome: "success"; leadId: string; trackConversion: boolean; preserveFields: false; showCallTextFallback: false }
  | {
      outcome: "error";
      preserveFields: true;
      showCallTextFallback: true;
      trackConversion: false;
      reason: string;
    };

/**
 * Confirmation is allowed only after the server reports a real Lead ID.
 * A bare `{ ok: true }` is treated as a failure so the form can never
 * claim the request was saved when storage did not verify it.
 */
export function interpretQuoteResponse(httpStatus: number, body: QuoteResponseBody | null | undefined): QuoteUiResult {
  const leadId = body?.leadId;
  if (httpStatus === 200 && body?.ok === true && typeof leadId === "string" && LEAD_ID_PATTERN.test(leadId)) {
    return {
      outcome: "success",
      leadId,
      trackConversion: body.duplicate !== true,
      preserveFields: false,
      showCallTextFallback: false,
    };
  }
  return {
    outcome: "error",
    preserveFields: true,
    showCallTextFallback: true,
    trackConversion: false,
    reason: body?.error ?? "storage_failed",
  };
}

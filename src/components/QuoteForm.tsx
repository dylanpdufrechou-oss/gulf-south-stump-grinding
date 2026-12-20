"use client";

import { sendGAEvent } from "@next/third-parties/google";
import { CallButton, TextButton } from "@/components/CtaButtons";
import { business } from "@/lib/site-config";

// Phase 1 revenue-protection hotfix. The online estimate form is temporarily
// disabled: submissions were confirmed with "Request received!" and then
// forwarded to a paused Zapier webhook, so leads were silently lost.
// This card is the only customer-facing replacement. Restore the form by
// reverting this commit, or roll production back to 002f23fd.
// See PHASE1_ROLLBACK.md.
export default function QuoteForm() {
  const telHref = `tel:${business.phoneE164}`;

  return (
    <div className="rounded-xl bg-brand-50 border border-brand-100 p-5 sm:p-6">
      <p className="text-base sm:text-lg leading-relaxed text-ink-500">
        Need a stump grinding estimate? Call or text{" "}
        <a
          href={telHref}
          onClick={() => sendGAEvent("event", "phone_click", { link_url: telHref })}
          className="whitespace-nowrap font-semibold text-brand-600 underline decoration-brand-300 underline-offset-2 hover:text-brand-700"
        >
          {business.phoneDisplay}
        </a>
        . For a faster estimate, text us a picture of your stump along with your location.
      </p>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        <CallButton className="min-h-12 w-full text-center !bg-ink-500 !text-white hover:!bg-ink-700 sm:flex-1" />
        <TextButton
          label="Text Photo for Estimate"
          variant="solid"
          className="min-h-12 w-full text-center sm:flex-1"
        />
      </div>
    </div>
  );
}

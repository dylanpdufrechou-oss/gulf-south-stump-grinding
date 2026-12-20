"use client";

import { business } from "@/lib/site-config";
import { trackPhoneClick, trackTextClick } from "@/lib/tracking";

export default function MobileContactBar() {
  return (
    <div
      data-testid="mobile-contact-bar"
      className="sm:hidden fixed inset-x-0 bottom-0 z-40 border-t border-black/10 bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_rgba(16,24,26,0.12)]"
    >
      <div className="grid grid-cols-2 gap-2 p-2">
        <a
          href={`tel:${business.phoneE164}`}
          onClick={trackPhoneClick}
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-ink-500 px-3 py-3 text-sm font-semibold text-white"
        >
          <PhoneIcon />
          Call Now
        </a>
        <a
          href={`sms:${business.smsE164}`}
          onClick={trackTextClick}
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-brand-500 px-3 py-3 text-sm font-semibold text-white"
        >
          Text for Estimate
        </a>
      </div>
    </div>
  );
}

function PhoneIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M6.6 10.8c1.4 2.8 3.8 5.2 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.5 21 3 13.5 3 4c0-.6.4-1 1-1h3.4c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1L6.6 10.8Z"
        fill="currentColor"
      />
    </svg>
  );
}

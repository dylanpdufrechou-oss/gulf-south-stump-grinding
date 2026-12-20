"use client";

import { business } from "@/lib/site-config";
import { trackPhoneClick, trackTextClick } from "@/lib/tracking";

export function ContactLink({
  kind,
  className,
  children,
  testId,
}: {
  kind: "tel" | "sms";
  className?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  const href = kind === "tel" ? `tel:${business.phoneE164}` : `sms:${business.smsE164}`;
  return (
    <a
      href={href}
      data-testid={testId}
      className={className}
      onClick={() => (kind === "tel" ? trackPhoneClick() : trackTextClick())}
    >
      {children}
    </a>
  );
}

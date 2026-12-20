"use client";

import { sendGAEvent } from "@next/third-parties/google";
import { business } from "@/lib/site-config";

type Fbq = (...args: unknown[]) => void;

export function trackMeta(event: "Lead" | "Contact", params?: Record<string, string>) {
  if (typeof window === "undefined") return;
  const fbq = (window as Window & { fbq?: Fbq }).fbq;
  if (typeof fbq !== "function") return;
  try {
    fbq("track", event, params ?? {});
  } catch {
    // Tracking must never block the customer.
  }
}

export function trackPhoneClick() {
  sendGAEvent("event", "phone_click", { link_url: `tel:${business.phoneE164}` });
  trackMeta("Contact", { method: "phone" });
}

export function trackTextClick() {
  sendGAEvent("event", "text_click", { link_url: `sms:${business.smsE164}` });
  trackMeta("Contact", { method: "sms" });
}

export function trackGenerateLead(serviceType: string) {
  sendGAEvent("event", "generate_lead", { form_id: "quote_form", service_type: serviceType });
  trackMeta("Lead", { content_name: "quote_form" });
}

export function trackFormError(reason: string) {
  sendGAEvent("event", "form_error", { form_id: "quote_form", error_code: reason });
}

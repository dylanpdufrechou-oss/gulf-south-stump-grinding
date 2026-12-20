import { generateLeadId, hashDetails, hashIp, idempotencyKey, normalizeCity, sha256 } from "./ids";
import { deliverNotification } from "./notify";
import type { LeadRuntime } from "./runtime";
import { DuplicateLeadError, LeadIdCollisionError, type QuoteResponseBody, type StoredLead, type StoredPhoto } from "./types";
import { checkTiming, parseLeadBody } from "./validate";

const MAX_BODY_CHARS = 6_000_000;

export type QuoteHandlerResult = { status: number; body: QuoteResponseBody };

export async function handleQuotePost(request: Request, runtime: LeadRuntime): Promise<QuoteHandlerResult> {
  let raw: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return fail(413, "invalid_body");
    raw = text ? JSON.parse(text) : null;
  } catch {
    return fail(400, "invalid_body");
  }

  const ip = clientIp(request.headers);
  const ipHash = ip ? hashIp(ip, runtime.ipHashSalt) : null;
  if (ipHash && !runtime.requestLimiter.allow(ipHash, runtime.now().getTime())) {
    return fail(429, "rate_limited");
  }

  const parsed = parseLeadBody(raw);
  if (!parsed.ok) return fail(400, parsed.error);
  if (parsed.value.honeypot) return fail(400, "rejected");

  const timing = checkTiming(parsed.value.startedAt, runtime.now().getTime(), runtime.minSubmitMs);
  if (!timing.ok) return fail(400, timing.error);

  if (!runtime.store || runtime.storageMode === "unconfigured") return fail(503, "storage_unconfigured");

  if (parsed.value.photos.length > 0 && !runtime.store.acceptsPhotoBytes) {
    return fail(503, "photos_not_persisted");
  }

  const cityNormalized = normalizeCity(parsed.value.city);
  const detailsHash = hashDetails(parsed.value.details);
  const key = idempotencyKey(parsed.value.phoneNormalized, cityNormalized, detailsHash);

  try {
    const existing = await runtime.store.findDuplicate(key, runtime.idempotencyWindowMs, runtime.now());
    if (existing) return { status: 200, body: { ok: true, leadId: existing.leadId, duplicate: true } };
  } catch {
    return fail(503, "storage_failed");
  }

  try {
    if (ipHash) {
      const since = new Date(runtime.now().getTime() - runtime.rateLimit.ipWindowMs);
      const recentIp = await runtime.store.countRecentByIpHash(ipHash, since);
      if (recentIp >= runtime.rateLimit.maxPerIp) return fail(429, "rate_limited");
    }
    const sincePhone = new Date(runtime.now().getTime() - runtime.rateLimit.phoneWindowMs);
    const recentPhone = await runtime.store.countRecentByPhone(parsed.value.phoneNormalized, sincePhone);
    if (recentPhone >= runtime.rateLimit.maxPerPhone) return fail(429, "rate_limited");
  } catch {
    return fail(503, "storage_failed");
  }

  const createdAt = runtime.now();
  const photos: StoredPhoto[] = parsed.value.photos.map((photo, index) => ({
    ...photo,
    id: `pending-${index}`,
    sizeBytes: photo.data.length,
    sha256: sha256(photo.data),
  }));
  const lead: StoredLead = {
    leadId: generateLeadId(createdAt),
    createdAt: createdAt.toISOString(),
    name: parsed.value.name,
    phone: parsed.value.phone,
    phoneNormalized: parsed.value.phoneNormalized,
    email: parsed.value.email,
    city: parsed.value.city,
    cityNormalized,
    serviceType: parsed.value.serviceType,
    details: parsed.value.details,
    detailsHash,
    idempotencyKey: key,
    notificationStatus: "failed_escalated",
    notificationAttempts: 0,
    notificationError: null,
    escalatedAt: null,
    jobberSyncStatus: "skipped",
    jobberRequestId: null,
    photoCount: photos.length,
    photos,
    photoLinks: [],
    ipHash,
    source: "website",
  };
  photos.forEach((photo, index) => {
    photo.id = `${lead.leadId}-${index + 1}`;
  });

  let saved = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await runtime.store.save(lead, runtime.idempotencyWindowMs);
      saved = true;
      break;
    } catch (error) {
      if (error instanceof DuplicateLeadError) {
        return { status: 200, body: { ok: true, leadId: error.existing.leadId, duplicate: true } };
      }
      if (error instanceof LeadIdCollisionError && attempt < 4) {
        lead.leadId = generateLeadId(runtime.now());
        photos.forEach((photo, index) => {
          photo.id = `${lead.leadId}-${index + 1}`;
        });
        continue;
      }
      console.error(JSON.stringify({ event: "lead_storage_failed", errorCode: "storage_failed" }));
      return fail(503, "storage_failed");
    }
  }
  if (!saved) return fail(503, "storage_failed");

  const delivery = await deliverNotification({
    lead,
    transports: runtime.transports,
    maxAttempts: runtime.notify.maxAttempts,
    delaysMs: runtime.notify.delaysMs,
    budgetMs: runtime.notify.budgetMs,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: runtime.now,
    escalate: (leadId, errorCode, attempts) => escalate(runtime, leadId, errorCode, attempts),
  });

  try {
    await runtime.store.updateNotification(lead.leadId, delivery);
  } catch {
    console.error(
      JSON.stringify({
        event: "lead_notification_escalation",
        leadId: lead.leadId,
        attempts: delivery.notificationAttempts,
        errorCode: "status_update_failed",
        alert: "Anna and Dylan",
      })
    );
  }

  try {
    const jobber = await runtime.jobber.syncLead(lead);
    await runtime.store.updateJobber(lead.leadId, jobber);
  } catch {
    console.error(JSON.stringify({ event: "jobber_sync_failed", leadId: lead.leadId }));
  }

  return { status: 200, body: { ok: true, leadId: lead.leadId } };
}

async function escalate(runtime: LeadRuntime, leadId: string, errorCode: string, attempts: number): Promise<void> {
  if (!runtime.escalationWebhookUrl) return;
  await fetch(runtime.escalationWebhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(runtime.escalationWebhookSecret ? { Authorization: `Bearer ${runtime.escalationWebhookSecret}` } : {}),
    },
    body: JSON.stringify({
      event: "lead_notification_escalation",
      leadId,
      attempts,
      errorCode,
      alert: "Anna and Dylan",
      at: runtime.now().toISOString(),
    }),
  });
}

function fail(status: number, error: QuoteResponseBody["error"]): QuoteHandlerResult {
  return { status, body: { ok: false, error } };
}

export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = headers.get("x-real-ip")?.trim();
  return real || null;
}

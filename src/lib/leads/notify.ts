import { formatPhone } from "./ids";
import { buildMime, sendSmtpMail, type SmtpAttachment } from "./smtp";
import { SERVICE_LABELS, type NotificationStatus, type StoredLead } from "./types";

export type NotifyTransport = {
  name: string;
  send: (lead: StoredLead) => Promise<void>;
};

export type DeliveryResult = {
  notificationStatus: NotificationStatus;
  notificationAttempts: number;
  notificationError: string | null;
  escalatedAt: string | null;
};

export function leadEmail(lead: StoredLead): { subject: string; text: string; attachments: SmtpAttachment[] } {
  const subject = `[GSSG Lead ${lead.leadId}] Estimate request — ${lead.city}`;
  const text = [
    "New website estimate request",
    `Lead ID: ${lead.leadId}`,
    "Attribution: DEPT=GSSG_Growth | ORIG_SOURCE=Website",
    `Name: ${lead.name}`,
    `Phone: ${formatPhone(lead.phoneNormalized)}`,
    `Email: ${lead.email || "(none)"}`,
    `City/Town: ${lead.city}`,
    `Service: ${SERVICE_LABELS[lead.serviceType]}`,
    `Details: ${lead.details || "(none)"}`,
    `Photos: ${lead.photoCount}`,
    `Stored at: ${lead.createdAt}`,
    "",
    "The lead is already saved. Reply to the customer even if Jobber sync is off.",
  ].join("\n");
  return {
    subject,
    text,
    attachments: lead.photos.map((photo) => ({
      filename: photo.filename,
      contentType: photo.contentType,
      data: photo.data,
    })),
  };
}

export function createSmtpTransport(options: {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  to: string[];
  send?: typeof sendSmtpMail;
}): NotifyTransport {
  const send = options.send ?? sendSmtpMail;
  return {
    name: "smtp",
    async send(lead) {
      const email = leadEmail(lead);
      await send({
        host: options.host,
        port: options.port,
        user: options.user,
        password: options.password,
        from: options.from,
        to: options.to,
        subject: email.subject,
        text: email.text,
        attachments: email.attachments,
      });
    },
  };
}

export function createWebhookTransport(options: {
  url: string;
  secret: string;
  fetchImpl?: typeof fetch;
}): NotifyTransport {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    name: "webhook",
    async send(lead) {
      const email = leadEmail(lead);
      const response = await fetchImpl(options.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.secret ? { Authorization: `Bearer ${options.secret}` } : {}),
        },
        body: JSON.stringify({
          leadId: lead.leadId,
          subject: email.subject,
          text: email.text,
          photoCount: lead.photoCount,
        }),
      });
      if (!response.ok) throw new Error("notify_webhook_failed");
    },
  };
}

export async function deliverNotification(options: {
  lead: StoredLead;
  transports: NotifyTransport[];
  escalate?: (leadId: string, errorCode: string, attempts: number) => Promise<void>;
  maxAttempts: number;
  delaysMs: number[];
  budgetMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  log?: (line: string) => void;
}): Promise<DeliveryResult> {
  const started = options.now().getTime();
  const log = options.log ?? ((line) => console.error(line));
  if (options.transports.length === 0) {
    const escalatedAt = options.now().toISOString();
    log(escalationLine(options.lead.leadId, 0, "notification_unconfigured"));
    await options.escalate?.(options.lead.leadId, "notification_unconfigured", 0).catch(() => undefined);
    return {
      notificationStatus: "failed_escalated",
      notificationAttempts: 0,
      notificationError: "notification_unconfigured",
      escalatedAt,
    };
  }

  let attempts = 0;
  let lastError = "notification_failed";
  for (let round = 0; round < options.maxAttempts; round++) {
    if (options.now().getTime() - started > options.budgetMs) break;
    for (const transport of options.transports) {
      attempts += 1;
      try {
        await transport.send(options.lead);
        return {
          notificationStatus: "sent",
          notificationAttempts: attempts,
          notificationError: null,
          escalatedAt: null,
        };
      } catch (error) {
        lastError = error instanceof Error ? error.message.slice(0, 80) : "notification_failed";
      }
    }
    const delay = options.delaysMs[Math.min(round, options.delaysMs.length - 1)] ?? 0;
    if (round < options.maxAttempts - 1 && delay > 0) await options.sleep(delay);
  }

  const escalatedAt = options.now().toISOString();
  log(escalationLine(options.lead.leadId, attempts, lastError));
  await options.escalate?.(options.lead.leadId, lastError, attempts).catch(() => undefined);
  return {
    notificationStatus: "failed_escalated",
    notificationAttempts: attempts,
    notificationError: lastError,
    escalatedAt,
  };
}

function escalationLine(leadId: string, attempts: number, errorCode: string): string {
  return JSON.stringify({
    event: "lead_notification_escalation",
    leadId,
    attempts,
    errorCode,
    alert: "Anna and Dylan",
    at: new Date().toISOString(),
  });
}

export { buildMime };

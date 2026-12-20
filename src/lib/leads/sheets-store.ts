import type { JobberUpdate, LeadStore, NotificationUpdate, ServiceType, StoredLead } from "./types";
import { DuplicateLeadError } from "./types";
import { googleAccessToken } from "./google-auth";

export const SHEET_HEADERS = [
  "leadId",
  "createdAt",
  "name",
  "phone",
  "email",
  "city",
  "serviceType",
  "details",
  "idempotencyKey",
  "notificationStatus",
  "notificationAttempts",
  "notificationError",
  "escalatedAt",
  "jobberSyncStatus",
  "jobberRequestId",
  "photoCount",
  "photoLinks",
  "ipHash",
] as const;

type FetchImpl = typeof fetch;

export class SheetsApiLeadStore implements LeadStore {
  readonly kind = "sheets" as const;
  readonly persistent = true;
  readonly acceptsPhotoBytes: boolean;

  constructor(
    private readonly options: {
      spreadsheetId: string;
      serviceAccountEmail: string;
      privateKey: string;
      driveFolderId: string;
      fetchImpl?: FetchImpl;
    }
  ) {
    this.acceptsPhotoBytes = Boolean(options.driveFolderId);
  }

  async ping(): Promise<void> {
    const token = await this.token();
    const response = await this.fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${this.options.spreadsheetId}?fields=spreadsheetId`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!response.ok) throw new Error("sheets_unreachable");
  }

  async findDuplicate(idempotencyKey: string, windowMs: number, now: Date): Promise<StoredLead | null> {
    const rows = await this.readRows();
    return findInRows(rows, idempotencyKey, windowMs, now);
  }

  async save(lead: StoredLead, windowMs: number): Promise<void> {
    const existing = await this.findDuplicate(lead.idempotencyKey, windowMs, new Date(lead.createdAt));
    if (existing) throw new DuplicateLeadError(existing);
    const stored = { ...lead, photoLinks: [...lead.photoLinks] };
    if (lead.photos.length > 0) {
      if (!this.options.driveFolderId) throw new Error("photos_not_persisted");
      stored.photoLinks = [];
      for (const photo of lead.photos) {
        stored.photoLinks.push(await this.uploadPhoto(lead.leadId, photo.filename, photo.contentType, photo.data));
      }
    }
    await this.append(stored);
  }

  async updateNotification(leadId: string, update: NotificationUpdate): Promise<void> {
    const { rowNumber, lead } = await this.requireRow(leadId);
    lead.notificationStatus = update.notificationStatus;
    lead.notificationAttempts = update.notificationAttempts;
    lead.notificationError = update.notificationError;
    lead.escalatedAt = update.escalatedAt;
    await this.writeRow(rowNumber, lead);
  }

  async updateJobber(leadId: string, update: JobberUpdate): Promise<void> {
    const { rowNumber, lead } = await this.requireRow(leadId);
    lead.jobberSyncStatus = update.jobberSyncStatus;
    lead.jobberRequestId = update.jobberRequestId;
    await this.writeRow(rowNumber, lead);
  }

  async countRecentByIpHash(ipHash: string, since: Date): Promise<number> {
    const rows = await this.readRows();
    return rows.filter((lead) => lead.ipHash === ipHash && Date.parse(lead.createdAt) >= since.getTime()).length;
  }

  async countRecentByPhone(phoneNormalized: string, since: Date): Promise<number> {
    const rows = await this.readRows();
    return rows.filter((lead) => lead.phoneNormalized === phoneNormalized && Date.parse(lead.createdAt) >= since.getTime())
      .length;
  }

  private async requireRow(leadId: string): Promise<{ rowNumber: number; lead: StoredLead }> {
    const rows = await this.readRows();
    const index = rows.findIndex((lead) => lead.leadId === leadId);
    if (index < 0) throw new Error("lead_not_found");
    return { rowNumber: index + 2, lead: rows[index]! };
  }

  private async readRows(): Promise<StoredLead[]> {
    const token = await this.token();
    const range = encodeURIComponent("Leads!A:R");
    const response = await this.fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${this.options.spreadsheetId}/values/${range}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!response.ok) throw new Error("sheets_read_failed");
    const payload = (await response.json()) as { values?: string[][] };
    const values = payload.values ?? [];
    if (values.length === 0) return [];
    const [header, ...data] = values;
    if (!header || header[0] !== "leadId") return data.map(rowToLead);
    return data.map(rowToLead);
  }

  private async append(lead: StoredLead): Promise<void> {
    const token = await this.token();
    const existing = await this.readRows();
    if (existing.length === 0) await this.writeHeader(token);
    const range = encodeURIComponent("Leads!A:R");
    const response = await this.fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${this.options.spreadsheetId}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ values: [leadToRow(lead)] }),
      }
    );
    if (!response.ok) throw new Error("sheets_append_failed");
  }

  private async writeHeader(token: string): Promise<void> {
    const range = encodeURIComponent("Leads!A1:R1");
    const response = await this.fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${this.options.spreadsheetId}/values/${range}?valueInputOption=RAW`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ values: [SHEET_HEADERS] }),
      }
    );
    if (!response.ok) throw new Error("sheets_header_failed");
  }

  private async writeRow(rowNumber: number, lead: StoredLead): Promise<void> {
    const token = await this.token();
    const range = encodeURIComponent(`Leads!A${rowNumber}:R${rowNumber}`);
    const response = await this.fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${this.options.spreadsheetId}/values/${range}?valueInputOption=RAW`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ values: [leadToRow(lead)] }),
      }
    );
    if (!response.ok) throw new Error("sheets_update_failed");
  }

  private async uploadPhoto(leadId: string, filename: string, contentType: string, data: Buffer): Promise<string> {
    const token = await this.token("https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file");
    const boundary = `gssg_${leadId}`;
    const meta = JSON.stringify({ name: `${leadId}-${filename}`, parents: [this.options.driveFolderId] });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Type: ${contentType}\r\nContent-Transfer-Encoding: base64\r\n\r\n`),
      Buffer.from(data.toString("base64")),
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const response = await this.fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    );
    if (!response.ok) throw new Error("drive_upload_failed");
    const payload = (await response.json()) as { id?: string; webViewLink?: string };
    if (!payload.id) throw new Error("drive_upload_failed");
    return payload.webViewLink || `https://drive.google.com/file/d/${payload.id}/view`;
  }

  private token(scope = "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file"): Promise<string> {
    return googleAccessToken({
      email: this.options.serviceAccountEmail,
      privateKey: this.options.privateKey,
      scope,
      fetchImpl: this.options.fetchImpl,
    });
  }

  private fetch(url: string, init?: RequestInit): Promise<Response> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    return fetchImpl(url, init);
  }
}

export class SheetsWebhookLeadStore implements LeadStore {
  readonly kind = "sheets" as const;
  readonly persistent = true;
  readonly acceptsPhotoBytes = true;

  constructor(
    private readonly options: {
      url: string;
      secret: string;
      fetchImpl?: FetchImpl;
    }
  ) {}

  async ping(): Promise<void> {
    const payload = await this.post({ action: "ping" });
    if (payload.ok !== true) throw new Error("sheets_unreachable");
  }

  async findDuplicate(idempotencyKey: string, windowMs: number, now: Date): Promise<StoredLead | null> {
    const payload = await this.post({ action: "find", idempotencyKey, since: new Date(now.getTime() - windowMs).toISOString() });
    return payload.lead ? webhookToLead(payload.lead) : null;
  }

  async save(lead: StoredLead, windowMs: number): Promise<void> {
    const existing = await this.findDuplicate(lead.idempotencyKey, windowMs, new Date(lead.createdAt));
    if (existing) throw new DuplicateLeadError(existing);
    const payload = await this.post({
      action: "save",
      lead: {
        ...publicLead(lead),
        photos: lead.photos.map((photo) => ({
          filename: photo.filename,
          contentType: photo.contentType,
          dataBase64: photo.data.toString("base64"),
        })),
      },
    });
    if (payload.ok !== true) throw new Error("sheets_append_failed");
  }

  async updateNotification(leadId: string, update: NotificationUpdate): Promise<void> {
    const payload = await this.post({ action: "update", leadId, ...update });
    if (payload.ok !== true) throw new Error("sheets_update_failed");
  }

  async updateJobber(leadId: string, update: JobberUpdate): Promise<void> {
    const payload = await this.post({ action: "update", leadId, ...update });
    if (payload.ok !== true) throw new Error("sheets_update_failed");
  }

  async countRecentByIpHash(ipHash: string, since: Date): Promise<number> {
    const payload = await this.post({ action: "count", field: "ipHash", value: ipHash, since: since.toISOString() });
    return Number(payload.count ?? 0);
  }

  async countRecentByPhone(phoneNormalized: string, since: Date): Promise<number> {
    const payload = await this.post({
      action: "count",
      field: "phoneNormalized",
      value: phoneNormalized,
      since: since.toISOString(),
    });
    return Number(payload.count ?? 0);
  }

  private async post(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(this.options.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.options.secret ? { "X-GSSG-Webhook-Secret": this.options.secret } : {}),
      },
      body: JSON.stringify({ ...body, token: this.options.secret }),
    });
    if (!response.ok) throw new Error("sheets_webhook_failed");
    return (await response.json()) as Record<string, unknown>;
  }
}

export class MirroringLeadStore implements LeadStore {
  readonly kind;
  readonly persistent;
  readonly acceptsPhotoBytes;

  constructor(
    private readonly primary: LeadStore,
    private readonly mirror: LeadStore
  ) {
    this.kind = primary.kind;
    this.persistent = primary.persistent;
    this.acceptsPhotoBytes = primary.acceptsPhotoBytes;
  }

  ping(): Promise<void> {
    return this.primary.ping();
  }

  pingMirror(): Promise<void> {
    return this.mirror.ping();
  }

  findDuplicate(idempotencyKey: string, windowMs: number, now: Date): Promise<StoredLead | null> {
    return this.primary.findDuplicate(idempotencyKey, windowMs, now);
  }

  async save(lead: StoredLead, windowMs: number): Promise<void> {
    await this.primary.save(lead, windowMs);
    await this.mirror.save(lead, windowMs).catch((error) => {
      console.error(JSON.stringify({ event: "lead_sheet_mirror_failed", leadId: lead.leadId, errorCode: errorCode(error) }));
    });
  }

  async updateNotification(leadId: string, update: NotificationUpdate): Promise<void> {
    await this.primary.updateNotification(leadId, update);
    await this.mirror.updateNotification(leadId, update).catch(() => undefined);
  }

  async updateJobber(leadId: string, update: JobberUpdate): Promise<void> {
    await this.primary.updateJobber(leadId, update);
    await this.mirror.updateJobber(leadId, update).catch(() => undefined);
  }

  countRecentByIpHash(ipHash: string, since: Date): Promise<number> {
    return this.primary.countRecentByIpHash(ipHash, since);
  }

  countRecentByPhone(phoneNormalized: string, since: Date): Promise<number> {
    return this.primary.countRecentByPhone(phoneNormalized, since);
  }
}

function findInRows(rows: StoredLead[], idempotencyKey: string, windowMs: number, now: Date): StoredLead | null {
  const cutoff = now.getTime() - windowMs;
  return rows.find((lead) => lead.idempotencyKey === idempotencyKey && Date.parse(lead.createdAt) >= cutoff) ?? null;
}

function leadToRow(lead: StoredLead): string[] {
  return [
    lead.leadId,
    lead.createdAt,
    lead.name,
    lead.phone,
    lead.email,
    lead.city,
    lead.serviceType,
    lead.details,
    lead.idempotencyKey,
    lead.notificationStatus,
    String(lead.notificationAttempts),
    lead.notificationError ?? "",
    lead.escalatedAt ?? "",
    lead.jobberSyncStatus,
    lead.jobberRequestId ?? "",
    String(lead.photoCount),
    lead.photoLinks.join(" "),
    lead.ipHash ?? "",
  ];
}

function rowToLead(row: string[]): StoredLead {
  const cell = (index: number) => row[index] ?? "";
  return {
    leadId: cell(0),
    createdAt: cell(1),
    name: cell(2),
    phone: cell(3),
    phoneNormalized: cell(3).replace(/\D/g, "").slice(-10),
    email: cell(4),
    city: cell(5),
    cityNormalized: cell(5).trim().toLowerCase(),
    serviceType: (cell(6) || "not-sure") as ServiceType,
    details: cell(7),
    detailsHash: "",
    idempotencyKey: cell(8),
    notificationStatus: cell(9) === "sent" ? "sent" : "failed_escalated",
    notificationAttempts: Number(cell(10) || 0),
    notificationError: cell(11) || null,
    escalatedAt: cell(12) || null,
    jobberSyncStatus: jobberStatus(cell(13)),
    jobberRequestId: cell(14) || null,
    photoCount: Number(cell(15) || 0),
    photos: [],
    photoLinks: cell(16).split(/\s+/).filter(Boolean),
    ipHash: cell(17) || null,
    source: "website",
  };
}

function jobberStatus(value: string): StoredLead["jobberSyncStatus"] {
  return value === "synced" || value === "failed" ? value : "skipped";
}

function publicLead(lead: StoredLead): Record<string, unknown> {
  return {
    leadId: lead.leadId,
    createdAt: lead.createdAt,
    name: lead.name,
    phone: lead.phone,
    phoneNormalized: lead.phoneNormalized,
    email: lead.email,
    city: lead.city,
    serviceType: lead.serviceType,
    details: lead.details,
    idempotencyKey: lead.idempotencyKey,
    notificationStatus: lead.notificationStatus,
    notificationAttempts: lead.notificationAttempts,
    notificationError: lead.notificationError,
    escalatedAt: lead.escalatedAt,
    jobberSyncStatus: lead.jobberSyncStatus,
    jobberRequestId: lead.jobberRequestId,
    photoCount: lead.photoCount,
    ipHash: lead.ipHash,
    source: lead.source,
  };
}

function webhookToLead(value: unknown): StoredLead {
  const lead = (value ?? {}) as Partial<StoredLead>;
  return {
    leadId: String(lead.leadId ?? ""),
    createdAt: String(lead.createdAt ?? new Date(0).toISOString()),
    name: String(lead.name ?? ""),
    phone: String(lead.phone ?? ""),
    phoneNormalized: String(lead.phoneNormalized ?? ""),
    email: String(lead.email ?? ""),
    city: String(lead.city ?? ""),
    cityNormalized: String(lead.city ?? "").toLowerCase(),
    serviceType: (lead.serviceType ?? "not-sure") as ServiceType,
    details: String(lead.details ?? ""),
    detailsHash: String(lead.detailsHash ?? ""),
    idempotencyKey: String(lead.idempotencyKey ?? ""),
    notificationStatus: lead.notificationStatus === "sent" ? "sent" : "failed_escalated",
    notificationAttempts: Number(lead.notificationAttempts ?? 0),
    notificationError: lead.notificationError ?? null,
    escalatedAt: lead.escalatedAt ?? null,
    jobberSyncStatus: lead.jobberSyncStatus === "synced" || lead.jobberSyncStatus === "failed" ? lead.jobberSyncStatus : "skipped",
    jobberRequestId: lead.jobberRequestId ?? null,
    photoCount: Number(lead.photoCount ?? 0),
    photos: [],
    photoLinks: [],
    ipHash: lead.ipHash ?? null,
    source: "website",
  };
}

function errorCode(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 80) : "sheet_mirror_failed";
}

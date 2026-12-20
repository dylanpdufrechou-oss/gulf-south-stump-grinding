import type { JobberUpdate, LeadStore, NotificationUpdate, ServiceType, StoredLead, StoredPhoto } from "./types";
import { DuplicateLeadError, LeadIdCollisionError } from "./types";

export type DbConn = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
};

export type DbPool = DbConn & {
  connect: () => Promise<DbConn & { release: () => void }>;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS gssg_leads (
  lead_id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  phone_normalized TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL,
  city_normalized TEXT NOT NULL,
  service_type TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  details_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  notification_status TEXT NOT NULL,
  notification_attempts INTEGER NOT NULL,
  notification_error TEXT,
  escalated_at TIMESTAMPTZ,
  jobber_sync_status TEXT NOT NULL,
  jobber_request_id TEXT,
  photo_count INTEGER NOT NULL,
  photo_links TEXT NOT NULL DEFAULT '',
  ip_hash TEXT,
  source TEXT NOT NULL DEFAULT 'website'
);
CREATE INDEX IF NOT EXISTS gssg_leads_idempotency_idx ON gssg_leads (idempotency_key, created_at DESC);
CREATE INDEX IF NOT EXISTS gssg_leads_phone_idx ON gssg_leads (phone_normalized, created_at DESC);
CREATE INDEX IF NOT EXISTS gssg_leads_ip_idx ON gssg_leads (ip_hash, created_at DESC);
CREATE TABLE IF NOT EXISTS gssg_lead_photos (
  photo_id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES gssg_leads(lead_id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data BYTEA NOT NULL
);`;

export class PostgresLeadStore implements LeadStore {
  readonly kind = "postgres" as const;
  readonly persistent = true;
  readonly acceptsPhotoBytes = true;
  private schemaReady: Promise<void> | null = null;

  constructor(private readonly pool: DbPool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async findDuplicate(idempotencyKey: string, windowMs: number, now: Date): Promise<StoredLead | null> {
    await this.ensureSchema();
    const since = new Date(now.getTime() - windowMs).toISOString();
    const result = await this.pool.query(
      `SELECT * FROM gssg_leads WHERE idempotency_key = $1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1`,
      [idempotencyKey, since]
    );
    return result.rows[0] ? mapLead(result.rows[0]) : null;
  }

  async save(lead: StoredLead, windowMs: number): Promise<void> {
    await this.ensureSchema();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lead.idempotencyKey]);
      const since = new Date(Date.parse(lead.createdAt) - windowMs).toISOString();
      const existing = await client.query(
        `SELECT * FROM gssg_leads WHERE idempotency_key = $1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 1`,
        [lead.idempotencyKey, since]
      );
      if (existing.rows[0]) {
        await client.query("COMMIT");
        throw new DuplicateLeadError(mapLead(existing.rows[0]));
      }
      await client.query(
        `INSERT INTO gssg_leads (
          lead_id, created_at, name, phone, phone_normalized, email, city, city_normalized,
          service_type, details, details_hash, idempotency_key, notification_status,
          notification_attempts, notification_error, escalated_at, jobber_sync_status,
          jobber_request_id, photo_count, photo_links, ip_hash, source
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22
        )`,
        leadParams(lead)
      );
      for (const photo of lead.photos) {
        await client.query(
          `INSERT INTO gssg_lead_photos (photo_id, lead_id, filename, content_type, size_bytes, sha256, data)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [photo.id, lead.leadId, photo.filename, photo.contentType, photo.sizeBytes, photo.sha256, photo.data]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      if (error instanceof DuplicateLeadError) throw error;
      await client.query("ROLLBACK").catch(() => undefined);
      if (isUniqueViolation(error)) throw new LeadIdCollisionError();
      throw error;
    } finally {
      client.release();
    }
  }

  async updateNotification(leadId: string, update: NotificationUpdate): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `UPDATE gssg_leads
       SET notification_status = $2, notification_attempts = $3, notification_error = $4, escalated_at = $5
       WHERE lead_id = $1`,
      [leadId, update.notificationStatus, update.notificationAttempts, update.notificationError, update.escalatedAt]
    );
  }

  async updateJobber(leadId: string, update: JobberUpdate): Promise<void> {
    await this.ensureSchema();
    await this.pool.query(
      `UPDATE gssg_leads SET jobber_sync_status = $2, jobber_request_id = $3 WHERE lead_id = $1`,
      [leadId, update.jobberSyncStatus, update.jobberRequestId]
    );
  }

  async countRecentByIpHash(ipHash: string, since: Date): Promise<number> {
    await this.ensureSchema();
    const result = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM gssg_leads WHERE ip_hash = $1 AND created_at >= $2`,
      [ipHash, since.toISOString()]
    );
    return numberFrom(result.rows[0]?.count);
  }

  async countRecentByPhone(phoneNormalized: string, since: Date): Promise<number> {
    await this.ensureSchema();
    const result = await this.pool.query(
      `SELECT COUNT(*)::int AS count FROM gssg_leads WHERE phone_normalized = $1 AND created_at >= $2`,
      [phoneNormalized, since.toISOString()]
    );
    return numberFrom(result.rows[0]?.count);
  }

  private ensureSchema(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = (async () => {
        for (const statement of SCHEMA.split(";").map((part) => part.trim()).filter(Boolean)) {
          await this.pool.query(statement);
        }
      })().catch((error) => {
        this.schemaReady = null;
        throw error;
      });
    }
    return this.schemaReady;
  }
}

const pools = new Map<string, DbPool>();

export async function createPostgresLeadStore(databaseUrl: string): Promise<PostgresLeadStore> {
  let pool = pools.get(databaseUrl);
  if (!pool) {
    const { Pool } = await import("pg");
    const local = /localhost|127\.0\.0\.1/.test(databaseUrl);
    pool = new Pool({
      connectionString: databaseUrl,
      max: 1,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
      ssl: local ? undefined : { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" },
    }) as unknown as DbPool;
    pools.set(databaseUrl, pool);
  }
  return new PostgresLeadStore(pool);
}

function leadParams(lead: StoredLead): unknown[] {
  return [
    lead.leadId,
    lead.createdAt,
    lead.name,
    lead.phone,
    lead.phoneNormalized,
    lead.email,
    lead.city,
    lead.cityNormalized,
    lead.serviceType,
    lead.details,
    lead.detailsHash,
    lead.idempotencyKey,
    lead.notificationStatus,
    lead.notificationAttempts,
    lead.notificationError,
    lead.escalatedAt,
    lead.jobberSyncStatus,
    lead.jobberRequestId,
    lead.photoCount,
    lead.photoLinks.join("\n"),
    lead.ipHash,
    lead.source,
  ];
}

function mapLead(row: Record<string, unknown>): StoredLead {
  return {
    leadId: String(row.lead_id),
    createdAt: new Date(String(row.created_at)).toISOString(),
    name: String(row.name),
    phone: String(row.phone),
    phoneNormalized: String(row.phone_normalized),
    email: String(row.email ?? ""),
    city: String(row.city),
    cityNormalized: String(row.city_normalized),
    serviceType: String(row.service_type) as ServiceType,
    details: String(row.details ?? ""),
    detailsHash: String(row.details_hash),
    idempotencyKey: String(row.idempotency_key),
    notificationStatus: row.notification_status === "sent" ? "sent" : "failed_escalated",
    notificationAttempts: numberFrom(row.notification_attempts),
    notificationError: row.notification_error ? String(row.notification_error) : null,
    escalatedAt: row.escalated_at ? new Date(String(row.escalated_at)).toISOString() : null,
    jobberSyncStatus:
      row.jobber_sync_status === "synced" || row.jobber_sync_status === "failed" ? row.jobber_sync_status : "skipped",
    jobberRequestId: row.jobber_request_id ? String(row.jobber_request_id) : null,
    photoCount: numberFrom(row.photo_count),
    photos: [] as StoredPhoto[],
    photoLinks: String(row.photo_links ?? "")
      .split("\n")
      .map((link) => link.trim())
      .filter(Boolean),
    ipHash: row.ip_hash ? String(row.ip_hash) : null,
    source: "website",
  };
}

function numberFrom(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "23505";
}

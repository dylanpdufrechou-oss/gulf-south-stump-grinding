export const SERVICE_TYPES = [
  "stump-grinding",
  "surface-roots",
  "small-tree-shrub",
  "not-sure",
] as const;

export type ServiceType = (typeof SERVICE_TYPES)[number];

export const SERVICE_LABELS: Record<ServiceType, string> = {
  "stump-grinding": "Stump Grinding",
  "surface-roots": "Surface Root Removal",
  "small-tree-shrub": "Small Tree & Shrub Removal",
  "not-sure": "Not sure",
};

export type PhotoInput = {
  filename: string;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  data: Buffer;
};

export type ParsedLead = {
  name: string;
  phone: string;
  phoneNormalized: string;
  email: string;
  city: string;
  serviceType: ServiceType;
  details: string;
  photos: PhotoInput[];
  honeypot: string;
  startedAt: number | null;
};

export type StoredPhoto = PhotoInput & {
  id: string;
  sizeBytes: number;
  sha256: string;
};

export type NotificationStatus = "sent" | "failed_escalated";

export type JobberSyncStatus = "skipped" | "synced" | "failed";

export type StoredLead = {
  leadId: string;
  createdAt: string;
  name: string;
  phone: string;
  phoneNormalized: string;
  email: string;
  city: string;
  cityNormalized: string;
  serviceType: ServiceType;
  details: string;
  detailsHash: string;
  idempotencyKey: string;
  notificationStatus: NotificationStatus;
  notificationAttempts: number;
  notificationError: string | null;
  escalatedAt: string | null;
  jobberSyncStatus: JobberSyncStatus;
  jobberRequestId: string | null;
  photoCount: number;
  photos: StoredPhoto[];
  photoLinks: string[];
  ipHash: string | null;
  source: "website";
};

export type NotificationUpdate = {
  notificationStatus: NotificationStatus;
  notificationAttempts: number;
  notificationError: string | null;
  escalatedAt: string | null;
};

export type JobberUpdate = {
  jobberSyncStatus: JobberSyncStatus;
  jobberRequestId: string | null;
};

export type LeadStoreKind = "postgres" | "sheets" | "memory";

export interface LeadStore {
  readonly kind: LeadStoreKind;
  readonly persistent: boolean;
  readonly acceptsPhotoBytes: boolean;
  ping(): Promise<void>;
  findDuplicate(idempotencyKey: string, windowMs: number, now: Date): Promise<StoredLead | null>;
  save(lead: StoredLead, windowMs: number): Promise<void>;
  updateNotification(leadId: string, update: NotificationUpdate): Promise<void>;
  updateJobber(leadId: string, update: JobberUpdate): Promise<void>;
  countRecentByIpHash(ipHash: string, since: Date): Promise<number>;
  countRecentByPhone(phoneNormalized: string, since: Date): Promise<number>;
}

export type QuoteErrorCode =
  | "invalid_body"
  | "missing_required_fields"
  | "invalid_name"
  | "invalid_phone"
  | "invalid_email"
  | "invalid_city"
  | "invalid_service"
  | "invalid_details"
  | "invalid_photo"
  | "rejected"
  | "too_fast"
  | "rate_limited"
  | "storage_unconfigured"
  | "storage_failed"
  | "photos_not_persisted";

export type QuoteResponseBody = {
  ok: boolean;
  leadId?: string;
  duplicate?: boolean;
  error?: QuoteErrorCode;
};

export class DuplicateLeadError extends Error {
  readonly existing: StoredLead;
  constructor(existing: StoredLead) {
    super("duplicate_lead");
    this.name = "DuplicateLeadError";
    this.existing = existing;
  }
}

export class LeadIdCollisionError extends Error {
  constructor() {
    super("lead_id_collision");
    this.name = "LeadIdCollisionError";
  }
}

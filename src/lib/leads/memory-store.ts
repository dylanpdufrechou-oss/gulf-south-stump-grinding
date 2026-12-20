import type { JobberUpdate, LeadStore, NotificationUpdate, StoredLead } from "./types";
import { DuplicateLeadError, LeadIdCollisionError } from "./types";

export class MemoryLeadStore implements LeadStore {
  readonly kind = "memory" as const;
  readonly persistent = false;
  readonly acceptsPhotoBytes = true;
  private readonly leads: StoredLead[] = [];
  failOnSave = false;
  failPing = false;

  async ping(): Promise<void> {
    if (this.failPing) throw new Error("memory_unreachable");
  }

  async findDuplicate(idempotencyKey: string, windowMs: number, now: Date): Promise<StoredLead | null> {
    const cutoff = now.getTime() - windowMs;
    return (
      this.leads.find((lead) => lead.idempotencyKey === idempotencyKey && Date.parse(lead.createdAt) >= cutoff) ?? null
    );
  }

  async save(lead: StoredLead, windowMs: number): Promise<void> {
    if (this.failOnSave) throw new Error("storage_failed");
    if (this.leads.some((existing) => existing.leadId === lead.leadId)) throw new LeadIdCollisionError();
    const duplicate = await this.findDuplicate(lead.idempotencyKey, windowMs, new Date(lead.createdAt));
    if (duplicate) throw new DuplicateLeadError(duplicate);
    this.leads.push(cloneLead(lead));
  }

  async updateNotification(leadId: string, update: NotificationUpdate): Promise<void> {
    const lead = this.require(leadId);
    lead.notificationStatus = update.notificationStatus;
    lead.notificationAttempts = update.notificationAttempts;
    lead.notificationError = update.notificationError;
    lead.escalatedAt = update.escalatedAt;
  }

  async updateJobber(leadId: string, update: JobberUpdate): Promise<void> {
    const lead = this.require(leadId);
    lead.jobberSyncStatus = update.jobberSyncStatus;
    lead.jobberRequestId = update.jobberRequestId;
  }

  async countRecentByIpHash(ipHash: string, since: Date): Promise<number> {
    return this.leads.filter((lead) => lead.ipHash === ipHash && Date.parse(lead.createdAt) >= since.getTime()).length;
  }

  async countRecentByPhone(phoneNormalized: string, since: Date): Promise<number> {
    return this.leads.filter(
      (lead) => lead.phoneNormalized === phoneNormalized && Date.parse(lead.createdAt) >= since.getTime()
    ).length;
  }

  get(leadId: string): StoredLead | undefined {
    const lead = this.leads.find((item) => item.leadId === leadId);
    return lead ? cloneLead(lead) : undefined;
  }

  private require(leadId: string): StoredLead {
    const lead = this.leads.find((item) => item.leadId === leadId);
    if (!lead) throw new Error("lead_not_found");
    return lead;
  }
}

function cloneLead(lead: StoredLead): StoredLead {
  return {
    ...lead,
    photos: lead.photos.map((photo) => ({ ...photo, data: Buffer.from(photo.data) })),
    photoLinks: [...lead.photoLinks],
  };
}

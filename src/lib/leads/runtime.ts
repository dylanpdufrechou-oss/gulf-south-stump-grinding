import { createJobberAdapter, type JobberSyncAdapter } from "./jobber";
import { MemoryLeadStore } from "./memory-store";
import { createSmtpTransport, createWebhookTransport, type NotifyTransport } from "./notify";
import { createPostgresLeadStore } from "./postgres-store";
import { MirroringLeadStore, SheetsApiLeadStore, SheetsWebhookLeadStore } from "./sheets-store";
import type { LeadStore } from "./types";

export type RateLimiter = {
  allow(key: string, nowMs: number): boolean;
};

export type LeadRuntime = {
  store: LeadStore | null;
  mirror: LeadStore | null;
  transports: NotifyTransport[];
  jobber: JobberSyncAdapter;
  now: () => Date;
  minSubmitMs: number;
  idempotencyWindowMs: number;
  requestLimiter: RateLimiter;
  notify: { maxAttempts: number; delaysMs: number[]; budgetMs: number };
  rateLimit: { maxPerIp: number; ipWindowMs: number; maxPerPhone: number; phoneWindowMs: number };
  ipHashSalt: string;
  escalationWebhookUrl: string;
  escalationWebhookSecret: string;
  storageMode: "postgres" | "sheets" | "postgres+sheets" | "memory" | "unconfigured";
  sheetsConfigured: boolean;
  postgresConfigured: boolean;
  smtpConfigured: boolean;
  notifyWebhookConfigured: boolean;
  zapierIgnored: boolean;
};

const memorySingleton = { store: null as MemoryLeadStore | null };
const sharedRequestLimiter = createRateLimiter(30, 15 * 60 * 1000);

export function getMemoryLeadStore(): MemoryLeadStore {
  if (!memorySingleton.store) memorySingleton.store = new MemoryLeadStore();
  return memorySingleton.store;
}

export function resetMemoryLeadStore(): void {
  memorySingleton.store = new MemoryLeadStore();
}

export function createRateLimiter(max: number, windowMs: number): RateLimiter & { reset: () => void } {
  const buckets = new Map<string, number[]>();
  return {
    allow(key: string, nowMs: number) {
      const recent = (buckets.get(key) ?? []).filter((stamp) => stamp >= nowMs - windowMs);
      if (recent.length >= max) {
        buckets.set(key, recent);
        return false;
      }
      recent.push(nowMs);
      buckets.set(key, recent);
      return true;
    },
    reset() {
      buckets.clear();
    },
  };
}

export function memoryStoreAllowed(env: NodeJS.ProcessEnv): boolean {
  return env.LEAD_STORE === "memory" && env.NODE_ENV !== "production" && !env.VERCEL_ENV;
}

export async function createRuntime(env: NodeJS.ProcessEnv = process.env): Promise<LeadRuntime> {
  const databaseUrl = env.DATABASE_URL?.trim() ?? "";
  const sheets = sheetsConfig(env);
  const postgresConfigured = Boolean(databaseUrl);
  const sheetsConfigured = sheets.kind !== "none";
  let store: LeadStore | null = null;
  let mirror: LeadStore | null = null;
  let storageMode: LeadRuntime["storageMode"] = "unconfigured";

  if (postgresConfigured) {
    const postgres = await createPostgresLeadStore(databaseUrl);
    if (sheetsConfigured) {
      mirror = createSheetsStore(sheets);
      store = new MirroringLeadStore(postgres, mirror);
      storageMode = "postgres+sheets";
    } else {
      store = postgres;
      storageMode = "postgres";
    }
  } else if (sheetsConfigured) {
    store = createSheetsStore(sheets);
    storageMode = "sheets";
  } else if (memoryStoreAllowed(env)) {
    store = getMemoryLeadStore();
    storageMode = "memory";
  }

  const smtpUser = env.ZOHO_SMTP_USER?.trim() ?? "";
  const smtpPassword = env.ZOHO_SMTP_PASSWORD?.trim() ?? "";
  const smtpConfigured = Boolean(smtpUser && smtpPassword);
  const notifyWebhookUrl = env.LEAD_NOTIFY_WEBHOOK_URL?.trim() ?? "";
  const transports: NotifyTransport[] = [];
  if (smtpConfigured) {
    const recipients = (env.LEAD_NOTIFY_TO?.trim() || smtpUser)
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    transports.push(
      createSmtpTransport({
        host: env.ZOHO_SMTP_HOST?.trim() || "smtp.zoho.com",
        port: Number(env.ZOHO_SMTP_PORT || 465),
        user: smtpUser,
        password: smtpPassword,
        from: env.LEAD_NOTIFY_FROM?.trim() || smtpUser,
        to: recipients,
      })
    );
  }
  if (notifyWebhookUrl) {
    transports.push(
      createWebhookTransport({
        url: notifyWebhookUrl,
        secret: env.LEAD_NOTIFY_WEBHOOK_SECRET?.trim() ?? "",
      })
    );
  }

  const hours = Number(env.LEAD_IDEMPOTENCY_WINDOW_HOURS || 24);
  return {
    store,
    mirror,
    transports,
    jobber: createJobberAdapter({
      accessToken: env.JOBBER_ACCESS_TOKEN?.trim() ?? "",
      graphqlUrl: env.JOBBER_GRAPHQL_URL?.trim() || "https://api.getjobber.com/api/graphql",
      apiVersion: env.JOBBER_GRAPHQL_VERSION?.trim() || "2025-04-16",
    }),
    now: () => new Date(),
    minSubmitMs: Number(env.LEAD_MIN_SUBMIT_MS || 2500),
    idempotencyWindowMs: (Number.isFinite(hours) && hours > 0 ? hours : 24) * 60 * 60 * 1000,
    requestLimiter: sharedRequestLimiter,
    notify: { maxAttempts: 3, delaysMs: [0, 300, 900], budgetMs: 8000 },
    rateLimit: {
      maxPerIp: 8,
      ipWindowMs: 15 * 60 * 1000,
      maxPerPhone: 6,
      phoneWindowMs: 60 * 60 * 1000,
    },
    ipHashSalt: env.LEAD_IP_HASH_SALT?.trim() || "gssg-lead-ip-v1",
    escalationWebhookUrl: env.LEAD_ESCALATION_WEBHOOK_URL?.trim() ?? "",
    escalationWebhookSecret: env.LEAD_ESCALATION_WEBHOOK_SECRET?.trim() ?? "",
    storageMode,
    sheetsConfigured,
    postgresConfigured,
    smtpConfigured,
    notifyWebhookConfigured: Boolean(notifyWebhookUrl),
    zapierIgnored: Boolean(env.ZAPIER_QUOTE_WEBHOOK_URL?.trim()),
  };
}

type SheetsConfig =
  | { kind: "none" }
  | { kind: "api"; email: string; privateKey: string; spreadsheetId: string; driveFolderId: string }
  | { kind: "webhook"; url: string; secret: string };

function sheetsConfig(env: NodeJS.ProcessEnv): SheetsConfig {
  const email = env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() ?? "";
  const privateKey = env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim() ?? "";
  const spreadsheetId = env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() ?? "";
  if (email && privateKey && spreadsheetId) {
    return {
      kind: "api",
      email,
      privateKey,
      spreadsheetId,
      driveFolderId: env.GOOGLE_DRIVE_FOLDER_ID?.trim() ?? "",
    };
  }
  const url = env.GOOGLE_SHEETS_WEBHOOK_URL?.trim() ?? "";
  if (url) return { kind: "webhook", url, secret: env.GOOGLE_SHEETS_WEBHOOK_SECRET?.trim() ?? "" };
  return { kind: "none" };
}

function createSheetsStore(config: Exclude<SheetsConfig, { kind: "none" }>): LeadStore {
  if (config.kind === "api") {
    return new SheetsApiLeadStore({
      spreadsheetId: config.spreadsheetId,
      serviceAccountEmail: config.email,
      privateKey: config.privateKey,
      driveFolderId: config.driveFolderId,
    });
  }
  return new SheetsWebhookLeadStore({ url: config.url, secret: config.secret });
}

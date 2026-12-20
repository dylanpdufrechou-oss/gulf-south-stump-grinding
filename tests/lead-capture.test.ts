import assert from "node:assert/strict";
import net from "node:net";
import { after, describe, it } from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { chicagoDateStamp, normalizePhone } from "../src/lib/leads/ids";
import { buildHealth } from "../src/lib/leads/health";
import { GraphQLJobberSyncAdapter, NoopJobberSyncAdapter } from "../src/lib/leads/jobber";
import { MemoryLeadStore } from "../src/lib/leads/memory-store";
import { deliverNotification, leadEmail } from "../src/lib/leads/notify";
import { PostgresLeadStore, type DbPool } from "../src/lib/leads/postgres-store";
import { interpretQuoteResponse } from "../src/lib/leads/response";
import { createRuntime, resetMemoryLeadStore, getMemoryLeadStore, type LeadRuntime } from "../src/lib/leads/runtime";
import { SheetsApiLeadStore, SheetsWebhookLeadStore } from "../src/lib/leads/sheets-store";
import { sendSmtpMail } from "../src/lib/leads/smtp";
import { handleQuotePost } from "../src/lib/leads/submit";
import { googleAccessToken, clearGoogleTokenCache } from "../src/lib/leads/google-auth";
import type { StoredLead } from "../src/lib/leads/types";

const NOW = new Date("2026-12-20T18:00:00.000Z");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xd9]);

function leadBody(now = NOW, extra: Record<string, unknown> = {}) {
  return {
    name: "Dylan Dufrechou",
    phone: "(985) 555-0100",
    email: "dylan@example.com",
    city: "Folsom",
    serviceType: "stump-grinding",
    details: "One oak stump by the fence",
    startedAt: now.getTime() - 10_000,
    gssg_hp: "",
    ...extra,
  };
}

function request(body: unknown, ip = "203.0.113.10") {
  return new Request("http://localhost/api/quote", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

function runtime(partial: Partial<LeadRuntime> = {}): { runtime: LeadRuntime; store: MemoryLeadStore; sent: StoredLead[] } {
  const store = (partial.store as MemoryLeadStore | undefined) ?? new MemoryLeadStore();
  const sent: StoredLead[] = [];
  const leadRuntime: LeadRuntime = {
    mirror: null,
    transports: [
      {
        name: "smtp",
        send: async (lead) => {
          sent.push(lead);
        },
      },
    ],
    jobber: new NoopJobberSyncAdapter(),
    now: () => NOW,
    minSubmitMs: 0,
    idempotencyWindowMs: 24 * 60 * 60 * 1000,
    requestLimiter: { allow: () => true },
    notify: { maxAttempts: 3, delaysMs: [0, 0, 0], budgetMs: 60_000 },
    rateLimit: { maxPerIp: 8, ipWindowMs: 15 * 60 * 1000, maxPerPhone: 6, phoneWindowMs: 60 * 60 * 1000 },
    ipHashSalt: "test-salt",
    escalationWebhookUrl: "",
    escalationWebhookSecret: "",
    storageMode: store ? "memory" : "unconfigured",
    sheetsConfigured: false,
    postgresConfigured: false,
    smtpConfigured: true,
    notifyWebhookConfigured: false,
    zapierIgnored: false,
    ...partial,
    store: partial.store === undefined ? store : partial.store,
  };
  if (partial.storageMode) leadRuntime.storageMode = partial.storageMode;
  return { runtime: leadRuntime, store: store as MemoryLeadStore, sent };
}

describe("quote submission", () => {
  it("saves a lead and returns its id only after storage succeeds", async () => {
    const { runtime: leadRuntime, store, sent } = runtime();
    const result = await handleQuotePost(
      request(leadBody(NOW, { photos: [{ filename: "stump.jpg", contentType: "image/jpeg", dataBase64: JPEG.toString("base64") }] })),
      leadRuntime
    );
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.match(result.body.leadId ?? "", /^WEB-20261220-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
    const saved = store.get(result.body.leadId!);
    assert.ok(saved);
    assert.equal(saved?.phoneNormalized, "9855550100");
    assert.equal(saved?.photoCount, 1);
    assert.equal(saved?.photos[0]?.data.length, JPEG.length);
    assert.equal(saved?.notificationStatus, "sent");
    assert.equal(saved?.jobberSyncStatus, "skipped");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.leadId, result.body.leadId);
    assert.match(leadEmail(saved!).text, /DEPT=GSSG_Growth \| ORIG_SOURCE=Website/);
  });

  it("returns 503 and does not notify when storage fails", async () => {
    const { runtime: leadRuntime, store, sent } = runtime();
    store.failOnSave = true;
    const result = await handleQuotePost(request(leadBody()), leadRuntime);
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { ok: false, error: "storage_failed" });
    assert.equal(result.body.leadId, undefined);
    assert.equal(sent.length, 0);
    assert.equal(store.get("anything"), undefined);
  });

  it("does not confirm when persistent storage is unconfigured, including a production memory flag", async () => {
    const memory = new MemoryLeadStore();
    const blocked = runtime({ store: memory, storageMode: "unconfigured" });
    const blockedResult = await handleQuotePost(request(leadBody()), blocked.runtime);
    assert.equal(blockedResult.status, 503);
    assert.equal(blockedResult.body.error, "storage_unconfigured");

    const production = await createRuntime({
      NODE_ENV: "production",
      LEAD_STORE: "memory",
      VERCEL_ENV: "preview",
      ZAPIER_QUOTE_WEBHOOK_URL: "https://hooks.zapier.com/hooks/catch/secret-value",
    } as NodeJS.ProcessEnv);
    assert.equal(production.storageMode, "unconfigured");
    assert.equal(production.zapierIgnored, true);
    const live = await handleQuotePost(request(leadBody(new Date())), production);
    assert.equal(live.status, 503);
    assert.equal(live.body.ok, false);
    const health = await buildHealth(production);
    assert.equal(health.httpStatus, 503);
    assert.equal(health.body.status, "down");
    assert.equal(health.body.legacy.zapier, "ignored");
    assert.equal(JSON.stringify(health.body).includes("secret-value"), false);
  });

  it("keeps a stored lead when notification fails and records retries plus escalation", async () => {
    const escalations: { url: string; body: Record<string, unknown> }[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      escalations.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    try {
      let attempts = 0;
      const { runtime: leadRuntime, store } = runtime({
        escalationWebhookUrl: "https://lead-desk.example/escalate",
        transports: [
          {
            name: "smtp",
            send: async () => {
              attempts += 1;
              throw new Error("smtp_421");
            },
          },
        ],
      });
      const result = await handleQuotePost(request(leadBody()), leadRuntime);
      assert.equal(result.status, 200);
      assert.ok(result.body.leadId);
      const saved = store.get(result.body.leadId!);
      assert.equal(saved?.notificationStatus, "failed_escalated");
      assert.equal(saved?.notificationAttempts, 3);
      assert.equal(attempts, 3);
      assert.ok(saved?.escalatedAt);
      assert.equal(escalations.length, 1);
      assert.equal(escalations[0]?.body.leadId, result.body.leadId);
      assert.equal(escalations[0]?.body.name, undefined);
      assert.equal(escalations[0]?.body.phone, undefined);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("retries a failed notification and marks it sent when a later attempt works", async () => {
    let attempts = 0;
    const { runtime: leadRuntime, store } = runtime({
      transports: [
        {
          name: "smtp",
          send: async () => {
            attempts += 1;
            if (attempts < 3) throw new Error("smtp_timeout");
          },
        },
      ],
    });
    const result = await handleQuotePost(request(leadBody()), leadRuntime);
    const saved = store.get(result.body.leadId!);
    assert.equal(saved?.notificationStatus, "sent");
    assert.equal(saved?.notificationAttempts, 3);
    assert.equal(saved?.escalatedAt, null);
  });

  it("returns the existing lead id for a duplicate and rejects honeypot or too-fast submits", async () => {
    const { runtime: leadRuntime, store, sent } = runtime();
    const first = await handleQuotePost(request(leadBody()), leadRuntime);
    const second = await handleQuotePost(
      request(leadBody(NOW, { phone: "9855550100", email: "other@example.com" })),
      leadRuntime
    );
    assert.equal(second.status, 200);
    assert.equal(second.body.duplicate, true);
    assert.equal(second.body.leadId, first.body.leadId);
    assert.equal(sent.length, 1);

    const changed = await handleQuotePost(request(leadBody(NOW, { details: "Two pine stumps" })), leadRuntime);
    assert.equal(changed.body.duplicate, undefined);
    assert.notEqual(changed.body.leadId, first.body.leadId);

    const honeypot = await handleQuotePost(request(leadBody(NOW, { gssg_hp: "https://spam.example" })), leadRuntime);
    assert.equal(honeypot.status, 400);
    assert.equal(honeypot.body.error, "rejected");

    const tooFast = runtime({ minSubmitMs: 5000 });
    const fast = await handleQuotePost(request(leadBody(NOW, { startedAt: NOW.getTime() - 500, details: "fast" })), tooFast.runtime);
    assert.equal(fast.status, 400);
    assert.equal(fast.body.error, "too_fast");
    assert.equal(store.get(first.body.leadId!)?.name, "Dylan Dufrechou");
  });

  it("rate limits repeated new leads from the same phone", async () => {
    const { runtime: leadRuntime } = runtime({
      rateLimit: { maxPerIp: 20, ipWindowMs: 60_000, maxPerPhone: 2, phoneWindowMs: 60 * 60 * 1000 },
    });
    assert.equal((await handleQuotePost(request(leadBody(NOW, { details: "one" })), leadRuntime)).status, 200);
    assert.equal((await handleQuotePost(request(leadBody(NOW, { details: "two" })), leadRuntime)).status, 200);
    const third = await handleQuotePost(request(leadBody(NOW, { details: "three" })), leadRuntime);
    assert.equal(third.status, 429);
    assert.equal(third.body.error, "rate_limited");
  });

  it("refuses photos when the configured store cannot keep the bytes", async () => {
    const sheets = new SheetsApiLeadStore({
      spreadsheetId: "sheet",
      serviceAccountEmail: "sheets@example.iam.gserviceaccount.com",
      privateKey: "unused",
      driveFolderId: "",
      fetchImpl: async () => {
        throw new Error("should not be called");
      },
    });
    const { runtime: leadRuntime } = runtime({
      store: sheets,
      storageMode: "sheets",
      sheetsConfigured: true,
    });
    const result = await handleQuotePost(
      request(leadBody(NOW, { photos: [{ filename: "a.jpg", dataBase64: JPEG.toString("base64") }] })),
      leadRuntime
    );
    assert.equal(result.status, 503);
    assert.equal(result.body.error, "photos_not_persisted");
  });
});

describe("customer-facing confirmation rules", () => {
  it("shows success only for a verified lead id and preserves the form otherwise", () => {
    const success = interpretQuoteResponse(200, { ok: true, leadId: "WEB-20261220-AB23" });
    assert.equal(success.outcome, "success");
    if (success.outcome === "success") assert.equal(success.trackConversion, true);

    const duplicate = interpretQuoteResponse(200, { ok: true, leadId: "WEB-20261220-AB23", duplicate: true });
    if (duplicate.outcome === "success") assert.equal(duplicate.trackConversion, false);

    for (const response of [
      { status: 200, body: { ok: true } },
      { status: 200, body: { ok: true, leadId: "not-a-lead" } },
      { status: 503, body: { ok: false, error: "storage_failed" as const } },
      { status: 500, body: null },
    ]) {
      const result = interpretQuoteResponse(response.status, response.body);
      assert.equal(result.outcome, "error");
      assert.equal(result.preserveFields, true);
      assert.equal(result.showCallTextFallback, true);
      assert.equal(result.trackConversion, false);
    }
  });
});

describe("health", () => {
  it("reports an integration outage without secrets or customer data", async () => {
    const down = new PostgresLeadStore({
      async query() {
        throw new Error("connect ECONNREFUSED secret-host.example password=super-secret-db");
      },
      async connect() {
        throw new Error("no");
      },
    });
    const { runtime: leadRuntime } = runtime({
      store: down,
      storageMode: "postgres",
      postgresConfigured: true,
      escalationWebhookSecret: "super-secret-escalation",
    });
    const report = await buildHealth(leadRuntime);
    assert.equal(report.httpStatus, 503);
    assert.equal(report.body.status, "down");
    assert.equal(report.body.storage.postgres, "unreachable");
    assert.equal(report.body.storage.reachable, false);
    const text = JSON.stringify(report.body);
    assert.equal(text.includes("super-secret"), false);
    assert.equal(text.includes("secret-host"), false);
    assert.equal(text.includes("Dylan"), false);

    const readyStore = new PostgresLeadStore({
      async query() {
        return { rows: [{ "?column?": 1 }] };
      },
      async connect() {
        throw new Error("unused");
      },
    });
    const ready = runtime({
      store: readyStore,
      storageMode: "postgres",
      postgresConfigured: true,
      smtpConfigured: true,
    });
    const readyReport = await buildHealth(ready.runtime);
    assert.equal(readyReport.httpStatus, 200);
    assert.equal(readyReport.body.status, "ready");
    assert.equal(readyReport.body.crm.jobber, "unconfigured");
  });
});

describe("storage adapters", () => {
  it("keeps postgres parameters out of the SQL text", async () => {
    const calls: { text: string; params?: unknown[] }[] = [];
    const conn = {
      async query(text: string, params?: unknown[]) {
        calls.push({ text, params });
        if (text.startsWith("SELECT * FROM gssg_leads WHERE idempotency_key")) return { rows: [] };
        return { rows: [] };
      },
      release() {},
    };
    const pool: DbPool = { query: conn.query, connect: async () => conn };
    const store = new PostgresLeadStore(pool);
    const hostile = "Robert'); DROP TABLE gssg_leads;--";
    await store.save(sampleLead({ name: hostile }), 1000);
    const insert = calls.find((call) => call.text.includes("INSERT INTO gssg_leads"));
    assert.ok(insert);
    assert.equal(insert?.text.includes(hostile), false);
    assert.equal(insert?.params?.includes(hostile), true);
    assert.equal(calls.some((call) => call.text.includes("pg_advisory_xact_lock")), true);
  });

  it("uses the sheets webhook for duplicate lookup and save", async () => {
    const rows: StoredLead[] = [];
    const store = new SheetsWebhookLeadStore({
      url: "https://script.google.com/macros/s/example/exec",
      secret: "sheet-secret",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { action: string; lead?: StoredLead; idempotencyKey?: string; token?: string };
        assert.equal(body.token, "sheet-secret");
        if (body.action === "find") {
          const lead = rows.find((item) => item.idempotencyKey === body.idempotencyKey) ?? null;
          return Response.json({ ok: true, lead });
        }
        if (body.action === "save" && body.lead) {
          rows.push(body.lead);
          return Response.json({ ok: true });
        }
        if (body.action === "update" || body.action === "count" || body.action === "ping") return Response.json({ ok: true, count: rows.length });
        return Response.json({ ok: false }, { status: 400 });
      },
    });
    const lead = sampleLead();
    await store.save(lead, 1000);
    const found = await store.findDuplicate(lead.idempotencyKey, 1000, NOW);
    assert.equal(found?.leadId, lead.leadId);
    await assert.rejects(() => store.save(lead, 1000));
  });
});

describe("jobber adapter", () => {
  it("no-ops when unconfigured and syncs with requestCreate when a token is present", async () => {
    const skipped = await new NoopJobberSyncAdapter().syncLead(sampleLead());
    assert.deepEqual(skipped, { jobberSyncStatus: "skipped", jobberRequestId: null });

    const calls: string[] = [];
    const adapter = new GraphQLJobberSyncAdapter({
      accessToken: "jobber-token-secret",
      fetchImpl: async (url, init) => {
        assert.equal(String(url), "https://api.getjobber.com/api/graphql");
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers["X-JOBBER-GRAPHQL-VERSION"], "2025-04-16");
        const body = JSON.parse(String(init?.body)) as { query: string };
        calls.push(body.query);
        if (body.query.includes("clientCreate")) {
          return Response.json({ data: { clientCreate: { client: { id: "client-1" }, userErrors: [] } } });
        }
        return Response.json({ data: { requestCreate: { request: { id: "request-9" }, userErrors: [] } } });
      },
    });
    const synced = await adapter.syncLead(sampleLead());
    assert.equal(synced.jobberSyncStatus, "synced");
    assert.equal(synced.jobberRequestId, "request-9");
    assert.equal(calls.some((query) => query.includes("requestCreate")), true);

    const rejected = new GraphQLJobberSyncAdapter({
      accessToken: "jobber-token-secret",
      fetchImpl: async () => Response.json({ data: { clientCreate: { client: null, userErrors: [{ message: "Last name is required" }] } } }),
    });
    const failed = await rejected.syncLead(sampleLead());
    assert.equal(failed.jobberSyncStatus, "failed");
    assert.equal(failed.jobberRequestId, null);
  });
});

describe("notification transport", () => {
  it("sends a Zoho-style SMTP message to a local test server", async () => {
    const received: string[] = [];
    const server = net.createServer((socket) => {
      socket.write("220 local\r\n");
      let dataMode = false;
      let data = "";
      socket.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        if (dataMode) {
          data += text;
          if (data.endsWith("\r\n.\r\n")) {
            received.push(data);
            dataMode = false;
            socket.write("250 accepted\r\n");
          }
          return;
        }
        const line = text.trim();
        if (line.startsWith("EHLO")) socket.write("250-local\r\n250 AUTH LOGIN\r\n");
        else if (line === "AUTH LOGIN") socket.write("334 user\r\n");
        else if (line === Buffer.from("desk@example.com").toString("base64")) socket.write("334 pass\r\n");
        else if (line === Buffer.from("app-password").toString("base64")) socket.write("235 ok\r\n");
        else if (line.startsWith("MAIL FROM") || line.startsWith("RCPT TO")) socket.write("250 ok\r\n");
        else if (line === "DATA") {
          dataMode = true;
          socket.write("354 go\r\n");
        } else if (line === "QUIT") socket.write("221 bye\r\n");
        else socket.write("250 ok\r\n");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    try {
      await sendSmtpMail({
        host: "127.0.0.1",
        port: address.port,
        user: "desk@example.com",
        password: "app-password",
        from: "desk@example.com",
        to: ["anna@example.com", "dylan@example.com"],
        subject: "Lead test",
        text: "Lead ID: WEB-20261220-TEST",
        mode: "plain",
        timeoutMs: 2000,
      });
    } finally {
      server.close();
    }
    assert.match(received.join("\n"), /WEB-20261220-TEST/);
    assert.match(received.join("\n"), /anna@example.com/);
  });

  it("escalates when every notification channel is missing", async () => {
    const lines: string[] = [];
    const result = await deliverNotification({
      lead: sampleLead(),
      transports: [],
      maxAttempts: 3,
      delaysMs: [0],
      budgetMs: 1000,
      sleep: async () => undefined,
      now: () => NOW,
      log: (line) => lines.push(line),
    });
    assert.equal(result.notificationStatus, "failed_escalated");
    assert.equal(result.notificationError, "notification_unconfigured");
    assert.match(lines[0] ?? "", /Anna and Dylan/);
    assert.equal((lines[0] ?? "").includes("9855550100"), false);
  });
});

describe("ids and development memory store", () => {
  it("stamps lead ids in America/Chicago and normalizes phones", () => {
    assert.equal(chicagoDateStamp(new Date("2026-12-20T04:30:00.000Z")), "20261219");
    assert.equal(chicagoDateStamp(new Date("2026-12-20T18:00:00.000Z")), "20261220");
    assert.equal(normalizePhone("+1 (985) 555-0100"), "9855550100");
    assert.equal(normalizePhone("555"), null);
  });

  it("allows the memory store only outside production and Vercel", async () => {
    resetMemoryLeadStore();
    const dev = await createRuntime({ NODE_ENV: "development", LEAD_STORE: "memory" } as NodeJS.ProcessEnv);
    assert.equal(dev.storageMode, "memory");
    assert.equal(dev.store?.persistent, false);
    const result = await handleQuotePost(request(leadBody(new Date(), { details: "dev memory lead" }), "203.0.113.50"), dev);
    assert.equal(result.status, 200);
    assert.ok(getMemoryLeadStore().get(result.body.leadId!));
    const devHealth = await buildHealth(dev);
    assert.equal(devHealth.body.status, "down");
    assert.equal(devHealth.body.storage.persistent, false);
  });

  it("signs a Google service-account JWT without calling the network until token exchange", async () => {
    clearGoogleTokenCache();
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    let called = false;
    const token = await googleAccessToken({
      email: "sheets@example.iam.gserviceaccount.com",
      privateKey: pem,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      fetchImpl: async (_url, init) => {
        called = true;
        const assertion = new URLSearchParams(String(init?.body)).get("assertion") ?? "";
        assert.equal(assertion.split(".").length, 3);
        return Response.json({ access_token: "ya29.test", expires_in: 3600 });
      },
    });
    assert.equal(called, true);
    assert.equal(token, "ya29.test");
  });
});

after(() => {
  resetMemoryLeadStore();
});

function sampleLead(extra: Partial<StoredLead> = {}): StoredLead {
  return {
    leadId: "WEB-20261220-TEST",
    createdAt: NOW.toISOString(),
    name: "Dylan Dufrechou",
    phone: "(985) 555-0100",
    phoneNormalized: "9855550100",
    email: "dylan@example.com",
    city: "Folsom",
    cityNormalized: "folsom",
    serviceType: "stump-grinding",
    details: "One oak stump by the fence",
    detailsHash: "hash",
    idempotencyKey: "same",
    notificationStatus: "failed_escalated",
    notificationAttempts: 0,
    notificationError: null,
    escalatedAt: null,
    jobberSyncStatus: "skipped",
    jobberRequestId: null,
    photoCount: 0,
    photos: [],
    photoLinks: [],
    ipHash: null,
    source: "website",
    ...extra,
  };
}

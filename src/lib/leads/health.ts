import type { LeadRuntime } from "./runtime";
import { MirroringLeadStore } from "./sheets-store";

export type HealthReport = {
  httpStatus: number;
  body: {
    ok: true;
    status: "ready" | "degraded" | "down";
    storage: {
      mode: LeadRuntime["storageMode"];
      persistent: boolean;
      reachable: boolean;
      postgres: "configured" | "unconfigured" | "unreachable";
      sheets: "configured" | "unconfigured" | "unreachable" | "mirror_unreachable";
    };
    notification: {
      status: "configured" | "unconfigured";
      smtp: "configured" | "unconfigured";
      webhook: "configured" | "unconfigured";
    };
    crm: { jobber: "configured" | "unconfigured" };
    legacy: { zapier: "ignored" | "unset" };
    checkedAt: string;
  };
};

export async function buildHealth(runtime: LeadRuntime): Promise<HealthReport> {
  const postgres: HealthReport["body"]["storage"]["postgres"] = !runtime.postgresConfigured
    ? "unconfigured"
    : (await settles(runtime.store?.ping() ?? Promise.reject(new Error("missing"))))
      ? "configured"
      : "unreachable";

  let sheets: HealthReport["body"]["storage"]["sheets"] = runtime.sheetsConfigured ? "configured" : "unconfigured";
  if (runtime.storageMode === "sheets" && runtime.store) {
    sheets = (await settles(runtime.store.ping())) ? "configured" : "unreachable";
  } else if (runtime.mirror instanceof MirroringLeadStore) {
    sheets = (await settles(runtime.mirror.pingMirror())) ? "configured" : "mirror_unreachable";
  }

  const persistent = runtime.store?.persistent === true && runtime.storageMode !== "memory";
  const storageReachable =
    persistent &&
    postgres !== "unreachable" &&
    sheets !== "unreachable" &&
    runtime.storageMode !== "unconfigured";
  const notificationConfigured = runtime.smtpConfigured || runtime.notifyWebhookConfigured;
  const status: HealthReport["body"]["status"] = !storageReachable
    ? "down"
    : !notificationConfigured || sheets === "mirror_unreachable"
      ? "degraded"
      : "ready";

  return {
    httpStatus: status === "down" ? 503 : 200,
    body: {
      ok: true,
      status,
      storage: {
        mode: runtime.storageMode,
        persistent,
        reachable: storageReachable,
        postgres,
        sheets,
      },
      notification: {
        status: notificationConfigured ? "configured" : "unconfigured",
        smtp: runtime.smtpConfigured ? "configured" : "unconfigured",
        webhook: runtime.notifyWebhookConfigured ? "configured" : "unconfigured",
      },
      crm: { jobber: runtime.jobber.configured ? "configured" : "unconfigured" },
      legacy: { zapier: runtime.zapierIgnored ? "ignored" : "unset" },
      checkedAt: runtime.now().toISOString(),
    },
  };
}

async function settles(promise: Promise<unknown>): Promise<boolean> {
  try {
    await withTimeout(promise, 2500);
    return true;
  } catch {
    return false;
  }
}

function withTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

import { formatPhone } from "./ids";
import { SERVICE_LABELS, type JobberSyncStatus, type StoredLead } from "./types";

const DEFAULT_URL = "https://api.getjobber.com/api/graphql";
const DEFAULT_VERSION = "2025-04-16";

export type JobberSyncResult = {
  jobberSyncStatus: JobberSyncStatus;
  jobberRequestId: string | null;
};

export interface JobberSyncAdapter {
  readonly configured: boolean;
  syncLead(lead: StoredLead): Promise<JobberSyncResult>;
}

export class NoopJobberSyncAdapter implements JobberSyncAdapter {
  readonly configured = false;
  async syncLead(lead: StoredLead): Promise<JobberSyncResult> {
    if (!lead.leadId) return { jobberSyncStatus: "failed", jobberRequestId: null };
    return { jobberSyncStatus: "skipped", jobberRequestId: null };
  }
}

/**
 * Direct Jobber GraphQL sync. No-ops until JOBBER_ACCESS_TOKEN is set.
 * A failed sync never removes the stored website lead.
 *
 * Flow when configured:
 * 1. clientCreate (name, phone, optional email, city on the property)
 * 2. requestCreate with the website Lead ID in the title and intake details
 */
export class GraphQLJobberSyncAdapter implements JobberSyncAdapter {
  readonly configured = true;

  constructor(
    private readonly options: {
      accessToken: string;
      graphqlUrl?: string;
      apiVersion?: string;
      fetchImpl?: typeof fetch;
      timeoutMs?: number;
    }
  ) {}

  async syncLead(lead: StoredLead): Promise<JobberSyncResult> {
    try {
      const client = await this.mutate<{
        clientCreate?: { client?: { id?: string } | null; userErrors?: { message: string }[] };
      }>(CLIENT_CREATE, { input: clientInput(lead) });
      const clientErrors = client.data?.clientCreate?.userErrors ?? [];
      if (client.errors?.length || clientErrors.length || !client.data?.clientCreate?.client?.id) {
        return { jobberSyncStatus: "failed", jobberRequestId: null };
      }
      const request = await this.mutate<{
        requestCreate?: { request?: { id?: string } | null; userErrors?: { message: string }[] };
      }>(REQUEST_CREATE, { input: requestInput(lead, client.data.clientCreate.client.id) });
      const requestErrors = request.data?.requestCreate?.userErrors ?? [];
      const requestId = request.data?.requestCreate?.request?.id ?? null;
      if (request.errors?.length || requestErrors.length || !requestId) {
        return { jobberSyncStatus: "failed", jobberRequestId: null };
      }
      return { jobberSyncStatus: "synced", jobberRequestId: requestId };
    } catch {
      return { jobberSyncStatus: "failed", jobberRequestId: null };
    }
  }

  private async mutate<T>(query: string, variables: Record<string, unknown>): Promise<{ data?: T; errors?: unknown[] }> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(this.options.graphqlUrl || DEFAULT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.options.accessToken}`,
        "Content-Type": "application/json",
        "X-JOBBER-GRAPHQL-VERSION": this.options.apiVersion || DEFAULT_VERSION,
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 4000),
    });
    if (!response.ok) throw new Error("jobber_http_failed");
    return (await response.json()) as { data?: T; errors?: unknown[] };
  }
}

export function createJobberAdapter(env: {
  accessToken: string;
  graphqlUrl: string;
  apiVersion: string;
}): JobberSyncAdapter {
  if (!env.accessToken) return new NoopJobberSyncAdapter();
  return new GraphQLJobberSyncAdapter({
    accessToken: env.accessToken,
    graphqlUrl: env.graphqlUrl,
    apiVersion: env.apiVersion,
  });
}

const CLIENT_CREATE = `
  mutation ClientCreate($input: ClientCreateInput!) {
    clientCreate(input: $input) {
      client { id }
      userErrors { message path }
    }
  }
`;

const REQUEST_CREATE = `
  mutation RequestCreate($input: RequestCreateInput!) {
    requestCreate(input: $input) {
      request { id }
      userErrors { message path }
    }
  }
`;

function clientInput(lead: StoredLead): Record<string, unknown> {
  const parts = lead.name.split(" ");
  const firstName = parts[0] || lead.name;
  const lastName = parts.length > 1 ? parts.slice(1).join(" ") : "Website";
  const input: Record<string, unknown> = {
    firstName,
    lastName,
    phones: [{ description: "MAIN", number: formatPhone(lead.phoneNormalized), primary: true, smsAllowed: true }],
    properties: [{ address: { city: lead.city, country: "United States", street1: "Address to be confirmed" } }],
  };
  if (lead.email) input.emails = [{ description: "MAIN", address: lead.email, primary: true }];
  return input;
}

function requestInput(lead: StoredLead, clientId: string): Record<string, unknown> {
  return {
    clientId,
    title: `Website estimate ${lead.leadId}`,
    assessment: {
      instructions: `${lead.leadId}. ${SERVICE_LABELS[lead.serviceType]} in ${lead.city}. Call ${formatPhone(lead.phoneNormalized)}.`,
    },
    requestDetails: {
      form: {
        sections: [
          {
            label: "Website estimate",
            items: [
              { label: "Lead ID", answerText: lead.leadId },
              { label: "Service", answerText: SERVICE_LABELS[lead.serviceType] },
              { label: "City", answerText: lead.city },
              { label: "Details", answerText: lead.details || "(none)" },
              { label: "Photos", answerText: String(lead.photoCount) },
              { label: "Attribution", answerText: "DEPT=GSSG_Growth | ORIG_SOURCE=Website" },
            ],
          },
        ],
      },
    },
  };
}

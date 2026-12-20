import { createSign } from "node:crypto";

type TokenCache = { token: string; expiresAt: number };

const tokens = new Map<string, TokenCache>();

export function normalizePrivateKey(value: string): string {
  return value.includes("\\n") ? value.replace(/\\n/g, "\n") : value;
}

export async function googleAccessToken(options: {
  email: string;
  privateKey: string;
  scope: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const cacheKey = `${options.email}|${options.scope}`;
  const cached = tokens.get(cacheKey);
  if (cached && cached.expiresAt > now() + 30_000) return cached.token;

  const issued = Math.floor(now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(
    JSON.stringify({
      iss: options.email,
      scope: options.scope,
      aud: "https://oauth2.googleapis.com/token",
      iat: issued,
      exp: issued + 3600,
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  signer.end();
  const assertion = `${header}.${claim}.${signer.sign(normalizePrivateKey(options.privateKey)).toString("base64url")}`;

  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) throw new Error("google_auth_failed");
  const payload = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!payload.access_token) throw new Error("google_auth_failed");
  tokens.set(cacheKey, { token: payload.access_token, expiresAt: now() + (payload.expires_in ?? 3600) * 1000 });
  return payload.access_token;
}

export function clearGoogleTokenCache(): void {
  tokens.clear();
}

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

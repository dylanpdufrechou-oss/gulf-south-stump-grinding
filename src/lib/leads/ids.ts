import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function chicagoDateStamp(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}${get("month")}${get("day")}`;
}

export function generateLeadId(now: Date, bytes: Buffer = randomBytes(4)): string {
  let suffix = "";
  for (let i = 0; i < 4; i++) suffix += ALPHABET[bytes[i]! % ALPHABET.length];
  return `WEB-${chicagoDateStamp(now)}-${suffix}`;
}

export function normalizePhone(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (national.length !== 10) return null;
  if (national.startsWith("0") || national.startsWith("1")) return null;
  return national;
}

export function formatPhone(national: string): string {
  return `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
}

export function normalizeCity(input: string): string {
  return input.trim().replace(/\s+/g, " ").toLowerCase();
}

export function hashDetails(details: string): string {
  const normalized = details.trim().replace(/\s+/g, " ").toLowerCase();
  return createHash("sha256").update(normalized).digest("hex");
}

export function idempotencyKey(phoneNormalized: string, cityNormalized: string, detailsHash: string): string {
  return createHash("sha256").update(`${phoneNormalized}|${cityNormalized}|${detailsHash}`).digest("hex");
}

export function hashIp(ip: string, salt: string): string {
  return createHash("sha256").update(`${salt}|${ip}`).digest("hex");
}

export function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

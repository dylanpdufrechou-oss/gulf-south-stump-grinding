import { normalizePhone } from "./ids";
import { SERVICE_TYPES, type ParsedLead, type PhotoInput, type QuoteErrorCode, type ServiceType } from "./types";

const MAX_PHOTOS = 3;
const MAX_PHOTO_BYTES = 1_000_000;
const MAX_DETAILS = 2000;

const NAME_PATTERN = /^[\p{L}][\p{L}\p{M}\s.'-]{1,79}$/u;
const CITY_PATTERN = /^[\p{L}][\p{L}\p{M}\s.'-]{1,59}$/u;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ParseResult = { ok: true; value: ParsedLead } | { ok: false; error: QuoteErrorCode };

export function parseLeadBody(raw: unknown): ParseResult {
  if (!raw || typeof raw !== "object") return { ok: false, error: "invalid_body" };
  const body = raw as Record<string, unknown>;

  const name = stringField(body.name);
  const phone = stringField(body.phone);
  const city = stringField(body.city);
  if (!name || !phone || !city) return { ok: false, error: "missing_required_fields" };
  if (!NAME_PATTERN.test(name)) return { ok: false, error: "invalid_name" };

  const phoneNormalized = normalizePhone(phone);
  if (!phoneNormalized) return { ok: false, error: "invalid_phone" };
  if (!CITY_PATTERN.test(city)) return { ok: false, error: "invalid_city" };

  const emailRaw = stringField(body.email);
  if (emailRaw && (emailRaw.length > 120 || !EMAIL_PATTERN.test(emailRaw))) {
    return { ok: false, error: "invalid_email" };
  }

  const serviceRaw = stringField(body.serviceType) || "stump-grinding";
  if (!SERVICE_TYPES.includes(serviceRaw as ServiceType)) return { ok: false, error: "invalid_service" };

  const details = stringField(body.details);
  if (details.length > MAX_DETAILS) return { ok: false, error: "invalid_details" };

  const photos = parsePhotos(body.photos);
  if (!photos.ok) return photos;

  const startedAt = typeof body.startedAt === "number" && Number.isFinite(body.startedAt) ? body.startedAt : null;

  return {
    ok: true,
    value: {
      name,
      phone,
      phoneNormalized,
      email: emailRaw,
      city,
      serviceType: serviceRaw as ServiceType,
      details,
      photos: photos.photos,
      honeypot: stringField(body.gssg_hp),
      startedAt,
    },
  };
}

export function checkTiming(
  startedAt: number | null,
  nowMs: number,
  minSubmitMs: number
): { ok: true } | { ok: false; error: "too_fast" | "rejected" } {
  if (startedAt === null) return { ok: false, error: "rejected" };
  const elapsed = nowMs - startedAt;
  if (elapsed < minSubmitMs) return { ok: false, error: "too_fast" };
  if (elapsed > 6 * 60 * 60 * 1000) return { ok: false, error: "rejected" };
  if (elapsed < -60_000) return { ok: false, error: "rejected" };
  return { ok: true };
}

function parsePhotos(value: unknown): { ok: true; photos: PhotoInput[] } | { ok: false; error: "invalid_photo" } {
  if (value == null) return { ok: true, photos: [] };
  if (!Array.isArray(value)) return { ok: false, error: "invalid_photo" };
  if (value.length > MAX_PHOTOS) return { ok: false, error: "invalid_photo" };

  const photos: PhotoInput[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return { ok: false, error: "invalid_photo" };
    const photo = item as Record<string, unknown>;
    const encoded = typeof photo.dataBase64 === "string" ? photo.dataBase64 : "";
    const base64 = encoded.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").replace(/\s/g, "");
    if (!base64 || base64.length > 1_400_000) return { ok: false, error: "invalid_photo" };
    let data: Buffer;
    try {
      data = Buffer.from(base64, "base64");
    } catch {
      return { ok: false, error: "invalid_photo" };
    }
    if (data.length === 0 || data.length > MAX_PHOTO_BYTES) return { ok: false, error: "invalid_photo" };
    const contentType = sniffImage(data);
    if (!contentType) return { ok: false, error: "invalid_photo" };
    photos.push({
      filename: sanitizeFilename(typeof photo.filename === "string" ? photo.filename : "stump-photo", contentType),
      contentType,
      data,
    });
  }
  return { ok: true, photos };
}

export function sniffImage(buf: Buffer): PhotoInput["contentType"] | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}

function sanitizeFilename(name: string, contentType: PhotoInput["contentType"]): string {
  const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
  const base = name
    .replace(/[/\\]/g, "")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "stump-photo"}.${ext}`;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

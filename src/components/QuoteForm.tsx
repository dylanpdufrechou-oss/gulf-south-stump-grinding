"use client";

import { useState } from "react";
import { business } from "@/lib/site-config";
import { interpretQuoteResponse } from "@/lib/leads/response";
import type { QuoteResponseBody } from "@/lib/leads/types";
import { trackFormError, trackGenerateLead, trackPhoneClick, trackTextClick } from "@/lib/tracking";

type Status = "idle" | "submitting" | "success" | "error";

type Fields = {
  name: string;
  phone: string;
  email: string;
  city: string;
  serviceType: string;
  details: string;
};

type LocalPhoto = {
  id: string;
  filename: string;
  contentType: string;
  dataBase64: string;
  previewUrl: string;
};

const SERVICES = [
  { value: "stump-grinding", label: "Stump Grinding" },
  { value: "surface-roots", label: "Surface Root Removal" },
  { value: "small-tree-shrub", label: "Small Tree & Shrub Removal" },
  { value: "not-sure", label: "Not sure" },
];

const EMPTY: Fields = {
  name: "",
  phone: "",
  email: "",
  city: "",
  serviceType: "stump-grinding",
  details: "",
};

export default function QuoteForm() {
  const [status, setStatus] = useState<Status>("idle");
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [photos, setPhotos] = useState<LocalPhoto[]>([]);
  const [honeypot, setHoneypot] = useState("");
  const [startedAt] = useState(() => Date.now());
  const [leadId, setLeadId] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [photoMessage, setPhotoMessage] = useState("");

  function update<K extends keyof Fields>(key: K, value: Fields[K]) {
    setFields((current) => ({ ...current, [key]: value }));
  }

  async function onPhotosSelected(list: FileList | null) {
    if (!list?.length) return;
    setPhotoMessage("");
    const next = [...photos];
    for (const file of Array.from(list)) {
      if (next.length >= 3) {
        setPhotoMessage("You can add up to 3 photos. Text the rest to us if you need to.");
        break;
      }
      const compressed = await compressPhoto(file);
      if ("error" in compressed) {
        setPhotoMessage(compressed.error);
        continue;
      }
      next.push({ id: `${file.name}-${next.length}-${compressed.dataBase64.slice(0, 12)}`, ...compressed });
    }
    setPhotos(next);
  }

  function removePhoto(id: string) {
    setPhotos((current) => {
      const photo = current.find((item) => item.id === id);
      if (photo) URL.revokeObjectURL(photo.previewUrl);
      return current.filter((item) => item.id !== id);
    });
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("submitting");
    setErrorMessage("");

    try {
      const response = await fetch("/api/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...fields,
          photos: photos.map(({ filename, contentType, dataBase64 }) => ({ filename, contentType, dataBase64 })),
          gssg_hp: honeypot,
          startedAt,
        }),
      });
      const body = (await response.json().catch(() => null)) as QuoteResponseBody | null;
      const result = interpretQuoteResponse(response.status, body);
      if (result.outcome === "success") {
        if (result.trackConversion) trackGenerateLead(fields.serviceType);
        setLeadId(result.leadId);
        setStatus("success");
        return;
      }
      trackFormError(result.reason);
      setErrorMessage(messageFor(result.reason));
      setStatus("error");
    } catch {
      trackFormError("network");
      setErrorMessage(messageFor("storage_failed"));
      setStatus("error");
    }
  }

  if (status === "success") {
    return (
      <div data-testid="quote-success" className="rounded-md border border-brand-100 bg-brand-50 p-6 text-center">
        <p className="font-heading text-lg font-bold text-ink-500">Request received!</p>
        <p className="mt-2 text-sm text-ink-500/80">
          Your lead number is <strong className="text-ink-500">{leadId}</strong>. We&apos;ve saved your details and
          will be in touch shortly.
        </p>
        <p className="mt-3 text-sm text-ink-500/70">
          If it&apos;s urgent, call or text{" "}
          <a
            href={`tel:${business.phoneE164}`}
            onClick={trackPhoneClick}
            className="font-semibold text-brand-600 hover:text-brand-700"
          >
            {business.phoneDisplay}
          </a>
          .
        </p>
      </div>
    );
  }

  return (
    <form data-testid="quote-form" onSubmit={handleSubmit} className="relative space-y-5">
      <div className="absolute -left-[9999px] h-0 w-0 overflow-hidden" aria-hidden="true">
        <label htmlFor="gssg_hp">Company website</label>
        <input
          id="gssg_hp"
          name="gssg_hp"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={honeypot}
          onChange={(event) => setHoneypot(event.target.value)}
        />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Full Name" name="name" autoComplete="name" required value={fields.name} onChange={(value) => update("name", value)} />
        <Field
          label="Phone Number"
          name="phone"
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          required
          value={fields.phone}
          onChange={(value) => update("phone", value)}
        />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="Email (optional)"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          value={fields.email}
          onChange={(value) => update("email", value)}
        />
        <Field
          label="City / Town"
          name="city"
          autoComplete="address-level2"
          required
          value={fields.city}
          onChange={(value) => update("city", value)}
        />
      </div>

      <div>
        <label className="mb-1.5 block text-sm font-medium text-ink-500" htmlFor="serviceType">
          Service Needed
        </label>
        <select
          id="serviceType"
          name="serviceType"
          value={fields.serviceType}
          onChange={(event) => update("serviceType", event.target.value)}
          className="w-full rounded-md border border-black/15 px-3.5 py-3 text-base text-ink-500 focus:outline-none focus:ring-2 focus:ring-brand-500"
        >
          {SERVICES.map((service) => (
            <option key={service.value} value={service.value}>
              {service.label}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className="mb-1.5 block text-sm font-medium text-ink-500" htmlFor="details">
          Tell us about the stump(s)
        </label>
        <textarea
          id="details"
          name="details"
          rows={4}
          value={fields.details}
          onChange={(event) => update("details", event.target.value)}
          placeholder="Number of stumps, approximate size, and access (fenced yard, tight side gate)"
          className="w-full rounded-md border border-black/15 px-3.5 py-3 text-base text-ink-500 focus:outline-none focus:ring-2 focus:ring-brand-500"
        />
      </div>

      <div>
        <label className="mb-1.5 block text-sm font-medium text-ink-500" htmlFor="stump-photos">
          Stump photos (optional)
        </label>
        <input
          id="stump-photos"
          data-testid="stump-photos"
          name="photos"
          type="file"
          accept="image/*"
          multiple
          onChange={(event) => {
            void onPhotosSelected(event.target.files);
            event.target.value = "";
          }}
          className="block w-full cursor-pointer rounded-md border border-dashed border-black/20 bg-brand-50/40 px-3.5 py-3 text-sm text-ink-500 file:mr-3 file:rounded-md file:border-0 file:bg-white file:px-3 file:py-2 file:text-sm file:font-semibold file:text-ink-500"
        />
        <p className="mt-1.5 text-xs text-ink-500/60">Up to 3 photos. On your phone, you can take a picture or choose one from your camera roll.</p>
        {photoMessage && <p className="mt-1.5 text-sm text-brand-600">{photoMessage}</p>}
        {photos.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-3">
            {photos.map((photo) => (
              <li key={photo.id} className="relative">
                {/* Local preview of a photo the customer just chose. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.previewUrl} alt="" className="h-20 w-20 rounded-md border border-black/10 object-cover" />
                <button
                  type="button"
                  onClick={() => removePhoto(photo.id)}
                  className="absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full bg-ink-500 text-xs font-bold text-white"
                  aria-label={`Remove ${photo.filename}`}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {status === "error" && (
        <div data-testid="quote-error" role="alert" className="rounded-md border border-brand-500 bg-brand-50 p-4">
          <p className="font-heading font-semibold text-ink-500">{errorMessage}</p>
          <p className="mt-1 text-sm text-ink-500/80">Your details are still in the form. Call or text and we&apos;ll take it from here.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <a
              data-testid="quote-call-fallback"
              href={`tel:${business.phoneE164}`}
              onClick={trackPhoneClick}
              className="inline-flex min-h-12 items-center justify-center rounded-md bg-ink-500 px-4 py-3 text-sm font-semibold text-white"
            >
              Call {business.phoneDisplay}
            </a>
            <a
              data-testid="quote-text-fallback"
              href={`sms:${business.smsE164}`}
              onClick={trackTextClick}
              className="inline-flex min-h-12 items-center justify-center rounded-md bg-brand-500 px-4 py-3 text-sm font-semibold text-white"
            >
              Text {business.phoneDisplay}
            </a>
          </div>
        </div>
      )}

      <button
        type="submit"
        disabled={status === "submitting"}
        className="inline-flex w-full items-center justify-center rounded-md bg-brand-500 px-6 py-3.5 font-semibold text-white transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
      >
        {status === "submitting" ? "Sending…" : "Send Quote Request"}
      </button>
    </form>
  );
}

function messageFor(reason: string): string {
  if (reason === "too_fast") return "Please take a moment to review your details, then send again.";
  if (reason === "rate_limited") return "We couldn't send another request from this phone just yet.";
  if (reason === "invalid_phone") return "Enter a 10-digit phone number so we can reach you.";
  if (reason === "invalid_email") return "That email doesn't look complete. You can leave it blank.";
  if (reason === "invalid_photo") return "One of those photos couldn't be saved. Use a JPG, PNG, or WEBP under 1 MB, or remove it and send again.";
  if (reason === "missing_required_fields" || reason === "invalid_name" || reason === "invalid_city") {
    return "Add your name, phone, and city, then send again.";
  }
  return "We couldn't save your request.";
}

function Field({
  label,
  name,
  type = "text",
  required = false,
  autoComplete,
  inputMode,
  value,
  onChange,
}: {
  label: string;
  name: string;
  type?: string;
  required?: boolean;
  autoComplete: string;
  inputMode?: "tel" | "email" | "text";
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium text-ink-500" htmlFor={name}>
        {label}
      </label>
      <input
        id={name}
        name={name}
        type={type}
        required={required}
        autoComplete={autoComplete}
        inputMode={inputMode}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-md border border-black/15 px-3.5 py-3 text-base text-ink-500 focus:outline-none focus:ring-2 focus:ring-brand-500"
      />
    </div>
  );
}

async function compressPhoto(
  file: File
): Promise<{ filename: string; contentType: string; dataBase64: string; previewUrl: string } | { error: string }> {
  if (file.size > 15 * 1024 * 1024) return { error: "That photo is over 15 MB. Choose a smaller one or text it to us." };
  if (file.type && !file.type.startsWith("image/")) return { error: "Please choose a photo (JPG, PNG, or WEBP)." };

  try {
    const bitmap = await loadBitmap(file);
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return { error: "We couldn't read that photo. Try a JPG or PNG." };
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.72));
    if (!blob) return { error: "We couldn't read that photo. Try a JPG or PNG." };
    if (blob.size > 1_000_000) return { error: "That photo is still too large after resizing. Try another one." };
    const dataBase64 = await blobToBase64(blob);
    return {
      filename: file.name || "stump-photo.jpg",
      contentType: "image/jpeg",
      dataBase64,
      previewUrl: URL.createObjectURL(blob),
    };
  } catch {
    return { error: "We couldn't read that photo. Try a JPG or PNG." };
  }
}

function loadBitmap(file: File): Promise<ImageBitmap> {
  if (typeof createImageBitmap === "function") return createImageBitmap(file);
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      createImageBitmap(image).then(resolve, reject);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("image_unreadable"));
    };
    image.src = url;
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? "");
      resolve(value.includes(",") ? value.split(",")[1]! : value);
    };
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(blob);
  });
}

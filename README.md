# Gulf South Stump Grinding

Marketing site for Gulf South Stump Grinding, serving Southeast Louisiana and South Mississippi.

## Development

```bash
npm run dev
```

## Structure

- `src/lib/site-config.ts` — single source of truth for business NAP (name/address/phone) and the service-area (parish/county/city) list. Every page reads from here.
- `src/lib/schema.tsx` — Schema.org JSON-LD helpers (LocalBusiness, Service, FAQPage, BreadcrumbList, Review).
- `src/app/service-areas/[city]/page.tsx` — dynamically generates one landing page per city in `site-config.ts`.

## Lead capture

`POST /api/quote` validates the estimate, then writes it to persistent storage **before** it responds. HTTP 200 `{ ok: true, leadId }` is returned only after that write succeeds. If storage is missing or fails, the response is HTTP 503 and the form keeps what the customer typed, with call/text buttons for (985) 224-7888.

Storage is Postgres/Neon (`DATABASE_URL`) and/or a Google Sheet (`GOOGLE_SHEETS_*` or the Apps Script in `scripts/google-sheets-webhook.js`). Notification is Zoho SMTP and/or an email webhook. Jobber `requestCreate` runs only when `JOBBER_ACCESS_TOKEN` is set; otherwise it is a no-op. Zapier is not part of delivery. See `lead-capture.env.example`.

`GET /api/quote/health` reports whether storage, notification, and Jobber are configured. It does not return secrets or customer data.

`LEAD_STORE=memory` exists for local automated tests only. It is ignored when `NODE_ENV=production` or `VERCEL_ENV` is set.

## Known TODOs

- Add Google Business Profile / social URLs to `business.sameAs` once created.
- Set the lead-capture environment variables on the Vercel **Preview** environment before judging a live preview submission. Until then, preview submissions correctly return 503.
- Add real reviews once available — do not fabricate review content.

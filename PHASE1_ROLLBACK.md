# Phase 1 rollback

The preview branch `cursor/lead-capture-preview-6114` replaces this temporary call/text card with the permanent lead capture form. That preview is not production. The steps below still roll the live hotfix back to `002f23fd`.

This hotfix only disables the online estimate form. Branding, SEO metadata, schema, and page URLs are unchanged. `/contact` stays HTTP 200. `POST /api/quote` returns HTTP 503 and does not call Zapier.

Production commit before this hotfix: `002f23fd` (`002f23fd7c9585ec7f105cfcab7fff03e7e321fa`) — "Show business hours in 12-hour AM/PM format on Contact page".

## Instant Vercel rollback

1. Open the Vercel project `gulf-south-stump-grinding`.
2. Go to Deployments and find the Production deployment built from commit `002f23fd`.
3. Use **Instant Rollback** / **Promote to Production** on that deployment.

No environment variables, DNS, or domain changes are required. Promoting `002f23fd` restores the previous form and the previous `/api/quote` handler immediately.

## Git revert

If this hotfix is already on `main`:

```bash
git revert <hotfix-commit-sha>
git push origin main
```

Vercel auto-deploys `main`. Use the Vercel promote path above when the form needs to come back before that deploy finishes.

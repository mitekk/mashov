# Security-header baseline for the frontend + documented dismissals

## Context

A codequalitycheck.com scan of the live public site (`https://mashov.mitya.dev`,
report `f4af1b62`, 2026-12-16) scored 74/100: 0 critical, 0 high, 2 medium, 7 low,
9 info.

The headline: **the backend already ships a full security-header set and the
frontend ships none.** `mashov-api.mitya.dev` returns CSP, HSTS, nosniff,
referrer-policy, COOP and CORP — all from `helmet()` at `backend/src/main.ts:17`.
The frontend has no `headers()` in `frontend/next.config.ts` and
`frontend/src/middleware.ts` only does auth, so `https://mashov.mitya.dev`
answers with no security headers at all. That single gap is 11 of the 18 findings.

Six more findings do not survive measurement and are closed with evidence rather
than code. The rest are three cheap real fixes plus a DNS triple.

Intended outcome: the frontend gets a header baseline mirroring the backend's,
the measurements are written down, and nothing in the attachment-preview path
breaks.

## Approach

Headers live in the repo, in `frontend/next.config.ts`, not in a Cloudflare
transform rule. CSP ships pragmatic now, nonce later.

### 1. The header module

New `frontend/src/lib/security-headers.ts`, exporting the header list.

```
Content-Security-Policy:
  default-src 'self';
  base-uri 'self';
  object-src 'none';
  frame-ancestors 'none';
  form-action 'self';
  script-src 'self' 'unsafe-inline' https://www.googletagmanager.com;
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob: https://www.google-analytics.com;
  font-src 'self';
  connect-src 'self' https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com;
  frame-src 'self' blob:;
  worker-src 'self' blob:;
  manifest-src 'self';
  upgrade-insecure-requests
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
```

`blob:` in `img-src` and `frame-src` is load-bearing: AttachmentPreview renders
`<img src={blob:}>` and `<iframe src={blob:}>`; DocxPreview embeds `data:` URLs.
HSTS carries no `preload`.

### 2. Wire it up — `frontend/next.config.ts`

- `async headers()` returning the list for `source: '/:path*'`.
- `poweredByHeader: false`.

`headers()` does not decorate middleware-generated redirects — document it.

### 3. Skip link — `frontend/src/components/layout/AppShell.tsx`

Add `id="main"` to `<main>` and a skip link as first child of the shell,
visually hidden until focused. Add `.skip-link` to `frontend/src/app/globals.css`.
Hebrew label, `data-testid="skip-to-main"`. CenteredShell gets nothing.

### 4. og:image — `frontend/src/app/opengraph-image.tsx`

Generate with `ImageResponse`, 1200x630, RTL, theme colour `#4f85bb`.
Repair `frontend/src/app/auth/sign-in/page.tsx`: its `openGraph` block drops
`type`, `locale`, `siteName` — add them back.

### 5. DNS — Cloudflare zone `mitya.dev` (`63687f9d656b0269b99c92d5a85e3e4e`)

- `MX mashov.mitya.dev 0 .` (null MX)
- `TXT mashov.mitya.dev "v=spf1 -all"`

No `_dmarc.mashov.mitya.dev`: `sp=reject` on the org domain covers it.

### 6. Write down the dismissals — `docs/ops/scan-findings-2026-12.md`

The measurement table with the commands that produced each number.
Plus ADR `docs/adr/00NN-frontend-security-headers.md` for the CSP strictness
choice.

## Verification

1. `npm run lint`
2. Unit — `frontend/src/lib/security-headers.test.ts`: CSP parses into expected
   directive map; `img-src`/`frame-src` allow `blob:`; `object-src`/
   `frame-ancestors` are `'none'`.
3. E2E — new `tests/e2e/security-headers.spec.ts` shaped like `seo.spec.ts`:
   headers on `/auth/sign-in`, on `/_next/static/**`, on `/api/v1/**`;
   `x-powered-by` absent.
4. `tests/e2e/attachments.spec.ts` must still pass.
5. Extend `tests/e2e/header.spec.ts` for the skip link and `tests/e2e/seo.spec.ts`
   for `og:image`, `og:type`, `og:locale`, `og:site_name`, plus
   `GET /opengraph-image` 200 + image content-type.
6. `npm run test:e2e`, then `docker compose up --build`.
7. Live, after deploy: curl the headers; open a PDF and an image preview.
8. DNS: `dig +short MX mashov.mitya.dev`; `dig +short TXT mashov.mitya.dev`.

## Out of scope

- Nonce-based `script-src` (ADR records why)
- Cross-Origin-Embedder-Policy (omitted with reasons)
- `mashov-api.mitya.dev` being publicly reachable

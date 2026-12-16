# Scan findings — codequalitycheck.com, 2026-12-16

Report `f4af1b62` against the live public site (`https://mashov.mitya.dev`).
Score 74/100: 0 critical, 0 high, 2 medium, 7 low, 9 info.

This file exists so the next report does not reopen the six findings that did
not survive measurement. Each row below says what was measured, with the command
that produced it, so a future reader can re-run it rather than take this on
trust. **Measurements are dated**: a dismissal is a statement about the system
on 2026-12-16, not a permanent exemption.

The headline: the backend already shipped a full security-header set and the
frontend shipped none. `helmet()` at `backend/src/main.ts:17` gives
`mashov-api.mitya.dev` CSP, HSTS, nosniff, referrer-policy, COOP and CORP, while
`frontend/next.config.ts` had no `headers()` at all and
`frontend/src/middleware.ts` only does auth. That single gap was **11 of the 18
findings**.

## Verdicts

| Finding | Severity | Verdict | Evidence |
|---|---|---|---|
| Missing CSP | medium | **Fixed** | No header, no meta tag. Now in `frontend/src/lib/security-headers.ts` |
| Missing HSTS | medium | **Fixed** | Absent on the frontend; the backend already sent `max-age=31536000; includeSubDomains`. Zone setting `security_header` is `enabled:false` |
| X-Frame-Options, X-Content-Type-Options | low | **Fixed** | Both absent |
| X-Powered-By disclosed | low | **Fixed** | `x-powered-by: Next.js`; `poweredByHeader` was unset |
| Referrer-Policy, Permissions-Policy, COOP, CORP | info | **Fixed** | All absent |
| Missing skip link | low | **Fixed** | `AppShell.tsx` `<main>` had no `id`, and `AppHeader` renders a child switcher and a menu button before it |
| Missing og:image | info | **Fixed** | No `og:image`. Three separate causes — see below |
| No-mail domain not hardened | low | **Partly fixed** | No MX, no SPF on `mashov.mitya.dev`. DMARC was already covered |
| Cross-Origin-Embedder-Policy | info | **Omitted, deliberate** | See below |
| No real 404 | low | **Dismissed** | See below |
| Render-blocking polyfills.js | low | **Dismissed** | See below |
| Brotli not used | info | **Dismissed** | See below |
| Too many JS files | info | **Dismissed** | See below |
| Slow response (1511 ms) | info | **Dismissed** | See below |

## The dismissals, with their evidence

### Cross-Origin-Embedder-Policy — omitted on purpose

Nothing in this app needs cross-origin isolation: no `SharedArrayBuffer`, no
threaded wasm. `require-corp` would therefore buy nothing and add a failure mode
for every future third-party subresource. COOP and CORP, which do carry their
weight, are both set.

### "No real 404" — an artifact of scanning anonymously

```bash
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://mashov.mitya.dev/anything
# 302 https://mashov.mitya.dev/auth/sign-in?next=%2Fanything
```

`middleware.ts` gates every non-public path, so an anonymous request to a
nonsense path is redirected to sign-in and answers 200 there. There is no
unauthenticated surface to 404 on. The scanner saw the redirect chain, not a
soft 404.

### Render-blocking `polyfills.js` — never fetched by the browsers in question

The tag is `<script src="…polyfills…" noModule>`. Any browser that supports ES
modules — which is every browser that can run this app — skips `noModule`
scripts entirely: it is neither fetched nor executed. Every other script in the
live HTML carries `async`.

### Brotli — already on, and measurably worse here

```bash
curl -sS -H 'Accept-Encoding: br'   -o /dev/null -w '%{size_download}\n' <asset-url>   # 40550
curl -sS -H 'Accept-Encoding: gzip' -o /dev/null -w '%{size_download}\n' <asset-url>   # 39627
```

Measured on `polyfills-42372ed130431b0a.js`: Cloudflare brotli **40,550 B** vs
origin gzip **39,627 B** — brotli is **2.3% worse**, because Cloudflare
recompresses at a low quality setting while Next's own gzip is level 6+. The
zone's `brotli` setting is already `on`; Cloudflare serves br when a client asks
for br alone and passes the origin's gzip through otherwise. Nothing to do.

### "Too many JS files" — 14 files, 186 KB, over HTTP/2

Route-level code splitting, which is what Next does and what keeps each route's
first load small. The report itself concedes that HTTP/2 makes the file count
moot. Bundling them back together would make every route pay for every other.

### Slow response (1511 ms) — not reproducible

Five consecutive TTFB samples:

```bash
for i in $(seq 5); do curl -sS -o /dev/null -w '%{time_starttransfer}\n' https://mashov.mitya.dev/auth/sign-in; done
# 0.346  0.126  0.149  0.120  0.109
```

346, 126, 149, 120, 109 ms. The scan caught a cold container or a cold TLS
handshake. Worth re-checking if it recurs in a later report, but there is no
standing problem to fix.

## DMARC was already covered

```bash
dig +short TXT _dmarc.mitya.dev
# "v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s"
```

`sp=reject` binds subdomains, so `mashov.mitya.dev` is already covered and a
`_dmarc.mashov.mitya.dev` record would be one more thing to keep in sync. The
null MX and SPF records are still worth adding, because they say "this host
sends and receives no mail" at the host itself:

```bash
dig +short MX  mashov.mitya.dev   # expect: 0 .
dig +short TXT mashov.mitya.dev   # expect: "v=spf1 -all"
```

Safe because the app sends no mail. The only mail-shaped code path,
`backend/src/auth/mfa.service.ts`, reads an address off the parent's Mashov
account — Mashov sends that code, not this app.

## Found while fixing, not in the report

Seven problems the scanner could not see, each caught by measuring rather than
by reading the plan:

1. **`/opengraph-image` was behind the auth gate.** The generated card answered
   `307` to an anonymous request, and every social crawler fetches it
   anonymously — so the card could never have rendered anywhere. It is now in
   `middleware.ts`'s `PUBLIC_FILES`, with a case in the unauthenticated e2e
   project.
2. **A page-level `openGraph` block silently dropped the card.** Next replaces
   `openGraph` wholesale rather than deep-merging it, so `/auth/sign-in` —
   the only page a crawler can reach — lost `og:type`, `og:locale`,
   `og:site_name` *and* the file-convention `og:image`. Confirmed both ways
   round against a real build.
3. **`upgrade-insecure-requests` breaks every non-HTTPS environment.** It was
   in the first draft of the CSP and cost a full e2e run — 304 of 377 tests
   failed. The directive rewrites subresources *and fetches* to `https://`, and
   browsers exempt only `localhost`; the compose stack answers on
   `http://frontend:3000`. Production, behind Cloudflare, would never have shown
   it. See [ADR-0049](../adr/0049-frontend-security-headers.md).
4. **A CSP with no `'unsafe-eval'` stops `next dev` dead.** Webpack's dev build
   wraps every client module in `eval()`. The shell paints and nothing
   hydrates. Caught in review, not by the suite — every check up to that point
   ran against a production build, which is the one mode where it does not
   happen. `script-src` now adds `'unsafe-eval'` under `NODE_ENV=development`
   only.
5. **Pinning one GA collection host silently undercounts.** GA4 picks the host
   per stream and region; a refused beacon logs a console violation and
   nothing else. Now wildcarded per Google's documented GA4 entries.
6. **`font-src 'self'` blocks a docx's embedded typeface**, which
   `docx-preview` emits as a `data:` URL — a silent re-flow in the attachment
   path this change promised not to break.
7. **Satori renders Hebrew mirrored.** The renderer behind `next/og` implements
   no bidi algorithm, and `direction: 'rtl'` does not help. The card read
   `םירוה זכרמ`. Visible only by rendering the PNG and looking at it — there is
   no error and no warning. See `frontend/src/lib/satori-bidi.ts`.

## What was deliberately not done

- **Nonce-based `script-src`.** `script-src` keeps `'unsafe-inline'`. See
  [ADR-0049](../adr/0049-frontend-security-headers.md) for why, and for what
  would have to change to remove it.
- **HSTS `preload`.** Submitting to the preload list is an apex-level commitment
  for all of `mitya.dev`, not this app's to make.
- **Moving any of this to a Cloudflare transform rule.** The zone holds 15+
  subdomains, two of them unproxied (`arbox`, `coolify`); a zone-wide
  `includeSubDomains` sent from the proxied apex would reach all of them. In the
  repo, the headers are versioned, reviewable, applied identically in
  docker-compose and e2e, and testable in CI.
- **`mashov-api.mitya.dev` being publicly reachable.** The scan only looked at
  the frontend host. The backend answers on its own public hostname while the
  frontend reaches it over the internal docker network as `backend:3000`. It is
  header-hardened and guarded, so this is not a finding — but whether that
  hostname needs to be public at all is a separate question worth its own look.

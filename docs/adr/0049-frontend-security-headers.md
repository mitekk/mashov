# ADR-0049: The Frontend's CSP Ships Pragmatic Now — `'unsafe-inline'` on `script-src`, Everything Else Tight

- **Date**: 2026-12-16
- **Status**: Accepted — **superseded in part by [ADR-0051](0051-csp-nonce-over-unsafe-inline.md)**, which replaces the `script-src` decision below. Its decision driver ("nothing in the app renders user-authored HTML") was false when written: `git grep dangerouslySetInnerHTML dc583d1` finds five sites, three of them school-authored HTML through DOMPurify. Everything else in this record still stands, and the body below is left as written — it is a dated record, not a living document.
- **Deciders**: User, Frontend agent
- **Related**: [ADR-0041](0041-self-hosted-image-optimization.md) and [ADR-0043](0043-self-hosted-font.md) — the same "this deployment has no CDN in front of the app, so do it in the container" reasoning that keeps these headers in the repo rather than on the zone

## Context and Problem Statement

A codequalitycheck.com scan of `https://mashov.mitya.dev` on 2026-12-16 scored
74/100. Measuring the findings turned up one cause behind most of them: **the
backend shipped a full security-header set and the frontend shipped none.**
`helmet()` at `backend/src/main.ts:17` gives `mashov-api.mitya.dev` a CSP, HSTS,
`nosniff`, a referrer policy, COOP and CORP. `frontend/next.config.ts` had no
`headers()` at all, and `frontend/src/middleware.ts` only does auth — so the
host that parents actually open in a browser answered with nothing. That gap was
11 of the report's 18 findings.

Adding most of the set is uncontroversial: the values are the backend's, already
in production, and nothing in the app depends on their absence. One directive is
not: **`script-src`**. A CSP worth having constrains script execution, and the
strict form of that directive is the single most effective control against
injected markup. It is also the one that cannot be switched on here without
giving something up.

Two facts about this app decide it:

- **`/auth/sign-in` is prerendered.** `x-nextjs-prerender: 1`, confirmed against
  a real build. It is the only page a crawler or a signed-out parent can reach,
  and it is served as static HTML.
- **That HTML carries inline scripts whose content changes per build.** Seven
  `self.__next_f.push(...)` streaming chunks from Next's RSC payload, plus the
  theme bootstrap in `layout.tsx` that has to run before first paint to avoid a
  light-mode flash on a dark-mode device.

So a hash-based `script-src` would need regenerating on every build of a payload
nobody controls, and a nonce-based one has to be minted per request — which
means middleware on every page, which makes every page dynamic and costs the
prerender.

The question this ADR settles is not "strict or lax". It is **which parts of a
CSP are worth having before that trade is made.**

## Decision Drivers

- The app is used by parents on their own devices, with a session cookie that
  grants access to their children's school data. XSS here is the worst case.
- Nothing in the app renders user-authored HTML. `dangerouslySetInnerHTML`
  appears twice, both with content this repo generates.
- The attachment preview points an `<img>` and an `<iframe>` at `blob:` URLs. A
  default-tight CSP breaks both, silently.
- Whatever ships has to be verifiable in CI, not just observable on the live
  site.
- Turnaround matters more than completeness: shipping eight headers now beats
  shipping nine after a refactor of how every page is rendered.

## Decision

**Ship the whole baseline now, with `script-src 'self' 'unsafe-inline'
https://www.googletagmanager.com`. Defer the nonce.**

The directives that cost nothing here are exactly the ones that stop an
injection from reaching anywhere useful, and all of them ship:

| Directive | Value | What it buys |
|---|---|---|
| `frame-ancestors` | `'none'` | Clickjacking. Strictly better than the `X-Frame-Options: DENY` that ships beside it for older engines |
| `object-src` | `'none'` | Shuts the plugin sink entirely |
| `base-uri` | `'self'` | Stops injected markup repointing every relative URL on the page |
| `form-action` | `'self'` | Stops an injected form posting the session somewhere else |
| `default-src` | `'self'` | Everything not named below |
| `connect-src` | `'self'` + analytics | Bounds exfiltration to hosts we list |

`'unsafe-inline'` on `script-src` does weaken the one directive it is on. It
does not weaken the others, and the gap between "no CSP at all" and "a CSP whose
`script-src` is permissive" is most of the value.

### `upgrade-insecure-requests` is deliberately absent

It was in the first draft of this policy, and it cost a full e2e run: **304 of
377 tests failed.**

The directive rewrites every subresource *and every `fetch`* to `https://`, and
browsers exempt only `localhost` from that. Production is served over HTTPS
behind Cloudflare, so there is nothing for it to upgrade there — but the
docker-compose stack answers on `http://frontend:3000`, a plain-HTTP origin that
is not localhost. Every same-origin API call was rewritten to a port with no TLS
listener. The shell rendered, the nav rendered, and no data ever arrived.

The distribution of failures is what identified it: every spec that drives a
browser failed, and every spec that only calls `request.get()` passed, because a
raw HTTP fetch ignores CSP entirely.

It buys nothing in exchange. Every subresource in this app is either a
same-origin relative URL or an explicit `https://` analytics host, so there is
no `http://` reference to upgrade, and HSTS already pins the document to HTTPS
in production.

The general rule it leaves behind — **no directive may make the policy
environment-dependent** — is now a unit test of its own. A CSP that behaves
differently in docker-compose than in production is a CSP whose bugs are found
in production.

### `blob:` in `img-src` and `frame-src` is load-bearing

`components/attachments/AttachmentPreview.tsx` renders image previews as
`<img src={blob:}>` and PDFs as `<iframe src={blob:}>`;
`components/attachments/DocxPreview.tsx` inlines a docx's embedded pictures as
`data:` URLs. A `default-src 'self'` with no `blob:` kills every attachment
preview with no console error and no visible cause — just an empty frame. The
component carried a note saying so before this change; that note is now a unit
test, and `tests/e2e/attachments.spec.ts` proves the pixels.

`connect-src` carries `blob:` as well. The app never fetches its own object
URLs -- it assigns them to `src` -- but `attachments.spec.ts` does, to prove a
PDF blob carries the *resolved* content type rather than
`application/octet-stream`, which is the difference between Chromium opening its
PDF viewer and showing a blank frame. Leaving it out silently removed the
suite's ability to check that. A `blob:` URL is same-origin and readable only by
the document that created it, so this permits no egress.

`object-src 'none'` stays hard despite the same note listing it, because the
preview switch in `lib/mime.ts` is a closed allowlist that deliberately has no
`<object>`/`<embed>` arm: a `blob:` URL in one of those inherits this document's
origin for scripting, which would turn a script-bearing SVG into stored XSS with
the session cookie attached. The e2e suite settled this rather than either comment: with
`object-src 'none'` live, the PDF arm renders and `attachments.spec.ts` passes.

### One exception to "one policy everywhere": `'unsafe-eval'` under `next dev`

Webpack's development build sets `devtool: 'eval-source-map'` and emits every
client module as `eval(__webpack_require__.ts(…))` — 48 of them in
`/_next/static/chunks/app/layout.js` alone. Under a policy without
`'unsafe-eval'`, `next dev` paints the SSR shell and hydrates nothing: no data,
no HMR, and an `EvalError` per module that few people would connect to a header.
That is `npm --prefix frontend run dev`, a Golden Command, and
`docker-compose.override.yml:27` runs the same command — so it is also the
"hot reload works in Docker" line in the Definition of Done.

So `script-src` gains `'unsafe-eval'` when `NODE_ENV === 'development'`, and
only then.

This looks like the `upgrade-insecure-requests` mistake and is its opposite.
That directive made **production** behave differently from everything the suite
exercised. This keys off development alone, and nothing is shipped or tested in
development mode: the e2e suite runs against a production image, and so does
production. The condition is `=== 'development'` rather than
`!== 'production'` precisely so that a test run — where `NODE_ENV` is `test` —
sees the policy production ships. An e2e assertion pins `'unsafe-eval'` out of
the production image.

### The analytics allowlist is wildcarded, because Google picks the host

GA4 resolves `/g/collect` to a per-stream, per-region host and has changed it
before. Pinning `region1.google-analytics.com` would turn a Google-side move
into a **silent undercount**: the beacon is refused, a console violation nobody
reads is logged, and nothing user-visible happens. The policy uses Google's own
documented GA4 entries — `https://*.google-analytics.com`,
`https://*.analytics.google.com`, `https://*.googletagmanager.com` — scoped to
`script-src`, `connect-src` and `img-src` only.

### `font-src` carries `data:`, for a docx that embeds its typeface

`DocxPreview` passes `useBase64URL: true` and leaves `ignoreFonts` off, so
`docx-preview` emits `@font-face { src: url(data:…) }` for any file a school
saved with Word's "embed fonts in the file". `font-src 'self'` refuses it and
the document silently re-flows in a fallback face — in exactly the preview path
this change promised not to break. The app's own typeface is same-origin woff2
and needs only `'self'`.

### The headers live in the repo, not on the zone

Cloudflare could add all of this with a transform rule. It would apply to the
live site only — no docker-compose, no e2e, no review, no history. In
`frontend/src/lib/security-headers.ts` they are versioned, reviewable, applied
identically everywhere the app runs, and unit-tested.

HSTS in particular must not move to the zone toggle: `mitya.dev` holds 15+
subdomains, two of them unproxied (`arbox`, `coolify`), and a zone-wide
`includeSubDomains` sent from the proxied apex would reach all of them.

### No `preload` on HSTS

Preload submission is an apex-level commitment for all of `mitya.dev` and
effectively irreversible on a useful timescale. Out of scope for a change about
one app.

### No Cross-Origin-Embedder-Policy

Nothing here needs cross-origin isolation — no `SharedArrayBuffer`, no threaded
wasm — so `require-corp` would buy nothing and add a failure mode for every
future third-party subresource. COOP and CORP, which do carry their weight, are
both set.

## Considered Alternatives

### Nonce-based `script-src` now

The correct end state, and what this ADR defers rather than rejects.

A nonce must be minted per request and written onto every inline script, which
in the App Router means generating it in `middleware.ts` and reading it back in
`layout.tsx`. Every page becomes dynamic. `/auth/sign-in` — the one page that is
both public and prerendered — would start rendering per request, trading the
prerender for a directive that protects a page with no user-controlled content
on it.

Worth revisiting when there is a reason for that page to be dynamic anyway, or
when Next can nonce a prerendered shell.

### Hash-based `script-src`

The inline content is Next's RSC streaming payload. Its bytes change whenever
the page's component tree does, so the hash set would have to be regenerated at
build time and injected into the header — build tooling to maintain, for a
payload we do not author. A stale hash fails closed: the page stops working.

### Report-only first

`Content-Security-Policy-Report-Only` would have surfaced violations without
breaking anything — genuinely the safer path, and the usual advice.

Rejected because it needs a report collector to be worth anything, and without
one it is a header that does nothing while reading as though the work is done.
The one real risk — the attachment preview — was identified by reading the code
before the policy was written, is covered by a unit test naming the exact
directives, and is proven end to end by `attachments.spec.ts` against a real
Chromium. That is better evidence than a report endpoint nobody is watching.

### Cloudflare transform rule

Covered above: invisible to review, to CI, and to every environment that is not
production.

## Consequences

**Good**

- Eight headers on every response, matching the backend, verifiable in CI.
- 2 medium and 4 low findings closed, with the rest documented in
  `docs/ops/scan-findings-2026-12.md`.
- `frame-ancestors`, `object-src`, `base-uri` and `form-action` are as strict as
  they can be, which is where most of the protection against injected markup
  actually lives.
- The policy is data in a tested module, so a typo is a failing test rather than
  a silently dropped directive — browsers ignore directives they cannot parse.

**Bad / accepted**

- `script-src` permits inline script. An injected `<script>` in this app's HTML
  would execute. Mitigated by there being no path for user content to reach the
  HTML, not by the CSP.
- Analytics is allowlisted by hostname on `script-src` and `connect-src`, so
  those two hosts are trusted to the extent the directive allows.
- Redirects from `middleware.ts` carry none of these headers — Next applies
  `headers()` to responses it renders, and a 302 has no document for a policy to
  govern. The page the redirect lands on carries the full set.
- `/api/v1/**` may answer with two values for some headers: the route handler
  copies the upstream response's headers wholesale and the backend runs helmet.
  Harmless — CSP governs documents, and nothing renders an API response as one.

**Operational note**

- `/opengraph-image` is served `public, immutable, max-age=31536000` (Next's
  prerender manifest) at a path with no cache-busting query, because a page that
  declares its own `openGraph` has to restate `images` by hand and the
  per-build query is not reproducible outside Next's resolver. **A redesigned
  card therefore needs a Cloudflare purge**, or a version query added to
  `OG_CARD.path`. Crawlers re-fetch on their own schedule, so this is an
  operational step, not a functional defect.

**Follow-up**

- Revisit the nonce when `/auth/sign-in` has another reason to be dynamic.
- `mashov-api.mitya.dev` is publicly reachable while the frontend talks to the
  backend over the docker network as `backend:3000`. Not a finding — it is
  header-hardened and guarded — but whether that hostname needs to be public is
  worth its own look.

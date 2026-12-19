# ADR-0051: `script-src` Gets a Per-Request Nonce — ADR-0049's Premise Was False

- **Date**: 2026-12-18
- **Status**: Accepted
- **Deciders**: User, Frontend agent
- **Supersedes**: the `script-src` decision in [ADR-0049](0049-frontend-security-headers.md) — **only** that one. Every other header, directive and omission ADR-0049 records still stands, including the deliberate absence of COEP, `upgrade-insecure-requests` and HSTS `preload`.
- **Related**: [ADR-0043](0043-self-hosted-font.md) — the self-hosted font, whose preload links move from the HTML to a `Link:` response header under this change · [ADR-0050](0050-no-store-by-default-on-api-responses.md) — the other half of the same round of scan work

## Context and Problem Statement

A third codequalitycheck.com scan (`a06833d8`, 2026-12-18) scored 76/100 and
raised one HIGH: `script-src 'unsafe-inline'`. That directive is ADR-0049's
deliberate debt, so a report naming it is not news. What is news is that **the
decision driver ADR-0049 recorded for it was factually wrong when it was
written.**

ADR-0049 says:

> Nothing in the app renders user-authored HTML. `dangerouslySetInnerHTML`
> appears twice, both with content this repo generates

and its Consequences repeat it: *"Mitigated by there being no path for user
content to reach the HTML."*

At `dc583d1` — the commit that added the CSP — that is not what the tree
contains:

```bash
git grep -n dangerouslySetInnerHTML dc583d1 -- frontend/src
# dc583d1:frontend/src/app/layout.tsx:206           ← ours (theme bootstrap)
# dc583d1:frontend/src/app/layout.tsx:209           ← ours (ld+json)
# dc583d1:frontend/src/components/conversation/MessageBubble.tsx:81
# dc583d1:frontend/src/components/ui/RichTextContent.tsx:38
# dc583d1:frontend/src/components/ui/RichTextContent.tsx:81
```

Five, not two, and **three of them render school-authored HTML that arrived from
Mashov**, passed through DOMPurify:

- `lib/richText.ts:82` (`sanitizeRichTextHtml`) feeds
  `components/ui/RichTextContent.tsx:38` and `:81`
- `components/conversation/MessageBubble.tsx:24` runs
  `DOMPurify.sanitize(rawHtml)` over mail bodies and renders the result at `:81`

A fourth path is not in that grep but belongs in the same list:
`lib/blob-actions.ts:122` builds a **same-origin, deliberately unsandboxed
`srcdoc`** print frame for a docx render, which therefore inherits this
document's policy.

All four predate the CSP by weeks to months — `de3ffa7` (2026-03-21), `0f55309`
(2026-11-18), `e7e6d19` / `faff634` (2026-11-19). ADR-0049 counted only the two
in `layout.tsx`.

## Decision Drivers

- **Which primitive a sanitizer bypass can actually reach.** HTML assigned
  through `innerHTML` never executes a `<script>` — the HTML spec forbids it.
  So the realistic payload out of a DOMPurify bypass is an **inline event
  handler** (`<img onerror=…>`) or a **`javascript:` URL**. Those are exactly
  and only what `'unsafe-inline'` re-enables. A nonce cannot whitelist them:
  nonces apply to script *elements*, never to attributes. The directive is
  therefore not "protection for a page with no user-controlled content on it"
  (ADR-0049's words about `/auth/sign-in`) — it is the control standing between
  a DOMPurify bypass and a parent's session cookie on `/inbox`.
- **ADR-0049's reason for refusing a nonce was a cost, not an impossibility.**
  It said hashes are unmaintainable (true, and still true) and that a nonce
  "has to come from middleware — which makes every page dynamic and costs the
  prerender". That is a price, and it turns out to be a cheap one here.
- **The record has to stop asserting something `git grep` disproves.** An ADR
  whose decision driver is false is worse than no ADR: the next person reads it
  and reasons from it.

## Considered Options

1. **Nonce-based `script-src`, minted in middleware** — chosen.
2. **Hashes** — still unmaintainable. The `self.__next_f.push(...)` flight
   chunks change per build and nobody controls their content.
3. **Keep `'unsafe-inline'` and harden the sanitizers instead** — DOMPurify is
   already the hardening. A CSP exists for the day it has a bypass; replacing
   defence in depth with "the first layer is good" is the reasoning that put
   this ADR here.
4. **Keep `'unsafe-inline'` and remove the three render paths** — they are the
   product. Mail bodies and school rich text are what parents open the app for.

## Decision Outcome

**Chosen: a per-request nonce.** `frontend/src/middleware.ts` mints 16 random
bytes per request and sets the policy twice — on the response, which is what the
browser enforces, and on the **forwarded request headers**, which is how the
nonce reaches Next.

### Why this is viable rather than theoretical

Verified against the installed Next 15.5.29, not assumed:

- `node_modules/next/dist/server/app-render/app-render.js:109` reads
  `content-security-policy` (or `…-report-only`) **off the request** and
  extracts the nonce via `get-script-nonce-from-header.js`, whose regex is
  `/^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/` against the first `script-src`
  directive, falling back to `default-src`.
- Next then stamps that nonce on every script it injects — **including the
  `self.__next_f.push(...)` flight chunks ADR-0049 called unhashable.** That is
  the whole reason a nonce works where a hash cannot.
- `@next/third-parties@16.2.4` `GoogleAnalytics` accepts a `nonce` prop
  (`dist/google/ga.js:15,30,37`) and forwards it to both the inline init and the
  gtag script. One prop, not a blocker.

Measured on a real `next build` + `next start`: **29 of 29 `<script>` tags carry
the nonce**, flight chunks, `noModule` polyfill, theme bootstrap and ld+json
included, and the response carries exactly one `Content-Security-Policy`.

### Two deliberate details

- **The CSP leaves `next.config.ts` entirely.** `headers()` is evaluated once at
  build time and cannot produce a per-request value, and a static policy sent
  *alongside* the middleware's would be **intersected** with it by the browser —
  a directive set containing no nonce, which is to say nothing inline runs.
  `/_next/static/**` is outside `config.matcher`, so those responses now carry
  the other seven headers and no policy. That is the right place to lose it: a
  CSP governs the document that loads a script, never the script file's own
  response.
- **The inbound `content-security-policy` request header is overwritten before
  any branch.** Next *trusts* that header as the nonce source, so a client
  sending `script-src 'nonce-attackerchosen'` would otherwise have its own value
  stamped onto the real scripts — handing it a nonce the response policy also
  accepts. Setting the header unconditionally closes it;
  `middleware.test.ts` asserts it.

### Also in this change

`default-src` becomes `'none'` and `media-src 'none'` is stated explicitly.
`default-src` is a **fallback**, so `'self'` was a standing permission for every
fetch directive the policy does not name; all of them are named, and `media-src`
was the only one still inheriting (`grep` finds no `<video>`, `<audio>` or
`new Audio` in `frontend/src`).

## Consequences

### The prerender, as predicted — 17 routes to 2

Reading `headers()` in the root layout opts every route that uses it out of
static generation. Measured both ways on the same tree, two real builds:

| | prerendered routes |
|---|---|
| hardcoded nonce (no `headers()`) | 17 |
| `headers()` nonce | 2 |

The two survivors are exactly `/sitemap.xml` and `/opengraph-image`, neither of
which uses the root layout — so ADR-0049's note about the OG card coming off a
cached render still holds. `/auth/sign-in` loses `x-nextjs-cache: HIT`; it is
already `cf-cache-status: DYNAMIC` and `no-store` (ADR-0050), so nothing is lost
at the edge, only Next's own full-route cache. These shells are thin wrappers
around client components.

### The font preloads — not a cost. They moved to a response header.

**Recorded here because this ADR first claimed the opposite.** `fonts.spec.ts:35`
failed on the first full e2e run — two `<link rel="preload" as="font">`
expected, zero received — and that was taken for a regression caused by dynamic
rendering. It is not. Under a dynamic render Next emits font preloads as a
**`Link:` response header** instead of markup:

```
link: </_next/static/media/0e7e88f8d82ce2cd.p.woff2>; rel=preload; as="font";
      crossorigin=""; nonce="…"; type="font/woff2",
      </_next/static/media/67ea4463d4a1f79e-s.p.woff2>; rel=preload; as="font"; …

<link … as="font"> in the HTML : 0
Link: entries with as="font"   : 2
byte sizes of those two URLs   : 7336, 22056   = assistant-hebrew, assistant-latin
latin-ext (11224)              : not preloaded
```

Exactly the hebrew + latin pair #32 established, latin-ext still excluded — and
acted on *earlier* than a `<head>` tag would be, since the header precedes the
first body byte. So there is no second cost: the prerender loss above is the
only one this change pays.

`fonts.spec.ts` keeps its original assertion verbatim in substance — exactly two
preloads, hebrew and latin identified by byte size against the committed files,
never latin-ext, `crossorigin` present, never `gstatic` — reading the `Link:`
header rather than the HTML. The guarantee did not change; only where to look
for it did.

### What did not change

`style-src 'unsafe-inline'` stays, and the scan's MEDIUM for it stays open.
`SyncingPageClient.tsx:259` (`width: ${progressPercent}%`),
`TimetableDayAgenda.tsx:137` and `TimetableWeekGrid.tsx:61` (a colour Mashov
chooses) are **dynamic** `style` attributes — unhashable by construction — and
`blob-actions.ts` builds `srcdoc` documents whose `<style>` blocks inherit this
policy. Removing it means moving those to CSS custom properties and nonce'ing
the print frame's styles: its own change, with its own regression surface in the
attachment path.

### How this is kept honest

- `security-headers.test.ts` asserts the nonce's exact form against Next's own
  regex, that it appears on `script-src` and nowhere else, and that no
  `'unsafe-inline'` survives there in any environment — including under
  `next dev`, where the policy still widens `'unsafe-eval'` only.
- The `'unsafe-inline'` assertion ADR-0049 left behind said its removal should
  be "a deliberate edit to a test that explains it". This was that edit.
- `tests/e2e/csp-nonce.spec.ts` is the layer that actually proves the policy is
  *satisfiable*: every other header assertion goes through `request.get()`,
  which never parses HTML, never executes a script and never enforces CSP —
  the blind spot that let `upgrade-insecure-requests` pass every header
  assertion while failing 304 browser-driving tests. It loads `/inbox` and
  `/auth/sign-in` with zero CSP violations, and proves the theme bootstrap ran
  **before `<body>` existed**, which is the only way to catch a light-mode flash.

## Correction, same day

Two things in this record were wrong when first written, both found by a review
of the branch before merge, and both re-measured against the running container
rather than argued:

1. **`/favicon.ico` was left with no policy at all.** `config.matcher` excluded
   it, which was harmless while `next.config.ts` sent the CSP on `/:path*`. It
   stopped being harmless here: there is no `public/favicon.ico` and no
   `app/favicon.ico` — only `favicon.svg` — so the path falls through to the App
   Router and renders `not-found.tsx` **through the root layout**, answering 404
   with a full HTML document, anonymously reachable. With middleware never
   running, nothing overwrote the inbound `content-security-policy` request
   header either: a request sending `script-src 'nonce-attackerchosen'` had that
   nonce stamped onto 26 of Next's injected `<script>` tags, on a response with
   no policy to enforce it. The matcher now excludes only `_next/static` and
   `_next/image`, neither of which can return a document, and
   `tests/e2e/security-headers.spec.ts` asserts the `/favicon.ico` 404 carries a
   nonce the client did not choose.
2. **The font-preload "cost" above did not exist** — see that section, now
   corrected. A real test guarantee had been retired to accommodate a regression
   that never happened; it is restored.

Also hardened while here: `content-security-policy-report-only` is deleted from
the forwarded request headers. `app-render.js:108` reads it as a fallback nonce
source, so it was shadowed only by the primary always being set — the protection
rested on an `||` in Next internals rather than on this middleware.

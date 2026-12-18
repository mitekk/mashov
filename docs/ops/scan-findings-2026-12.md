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

---

# Round 2 — report `7ce1be8f`, 2026-12-16

Second scan of the same URL. Score **75/100**: 0 critical, 0 high, **3 medium**,
7 low, 8 info — one point above the first report, and 11 of the 18 findings are
the first report's verbatim.

## The finding behind the finding: the branch never shipped

Measured before planning anything:

```bash
curl -sSD - -o /dev/null https://mashov.mitya.dev/auth/sign-in
# cache-control: s-maxage=31536000 · x-powered-by: Next.js · cf-cache-status: DYNAMIC
# no CSP, no HSTS, no X-Frame-Options, no X-Content-Type-Options, no Referrer-Policy
```

`origin/master` was at `ab95d81`; round one's seven commits existed only in a
worktree, and CI has no deploy job — Coolify tracks `master`. **The scanner
measured the pre-branch site.** Nothing about those 11 findings needed
rethinking; they needed deploying (PR #72).

Two findings did move between the reports, and both vindicate round one's
measurements rather than contradicting them:

- **"Slow response 1511 ms" is gone.** 686 ms this scan, consistent with the
  109–346 ms samples recorded above. Dismissed on measurement in round one, and
  it dropped out of the report on its own.
- **One new medium appeared**, and drilling into it is where this round earned
  its keep.

## "Sensitive Page Is Cacheable" — fixed, but not where it was reported

The scanner says this about `/auth/sign-in`. That page's HTML is a blank form;
recovering it from a cache leaks nothing. But the same question asked of the
surfaces a scanner **cannot authenticate to reach** had a much worse answer:

```bash
curl -sSD - -o /dev/null https://mashov-api.mitya.dev/api/v1/auth/schools
# etag: W/"54889-…"     ← present
# cache-control:         ← ABSENT
```

`helmet()` sets no `Cache-Control`, and `grep` found exactly one
`setHeader('Cache-Control')` in the whole backend — on `GET /sync/data-version`. A
response carrying a validator and no freshness directive is *storable*, and
`frontend/src/app/api/v1/[...path]/route.ts:121` rebuilds its response from
`new Headers(upstream.headers)`, stripping only hop-by-hop plus
`content-encoding`/`content-length` — so "no Cache-Control" propagated intact to
the browser. **A child's grades, homework, behaviour records and private
messages could sit in the browser's on-disk cache of a shared device.** That is
the real finding, on the endpoints that actually carry data, and no external
scanner will ever report it.

### What is deliberately NOT no-store

The scanner named a header on an HTML document, and that header still ships on
every route outside `/auth/**` and `/more/schools/new`: the authenticated page
shells (`/home`, `/children/[studentGuid]`, `/inbox/[conversationId]`) are thin
server wrappers around client components, so they are prerendered and carry
`s-maxage=31536000` like sign-in did. That is intentional, not an oversight:

- those documents contain **no personal data** — every byte a parent reads
  arrives from `/api/v1/**`, which is now `no-store` end to end;
- they all set `robots: { index: false }`;
- `cf-cache-status` is `DYNAMIC`, so nothing is being served from a shared cache
  today anyway.

So "fixed at the real cause" means the data is no longer storable. The *shells*
still are, and recovering one from a cache yields the same empty skeleton a
signed-out visitor gets. If that judgement ever stops holding — a shell that
server-renders a child's name, say — it needs revisiting.

Fixed at the backend (`common/middleware/cache-control.middleware.ts`), not at
the proxy: `mashov-api.mitya.dev` is publicly reachable on its own hostname, so
a proxy-only fix would leave the direct host exposed. See ADR-0050 for why
blanket-by-default. The auth routes got their own narrow
`/auth/:path*` rule in `next.config.ts` — deliberately **not** an addition to
`securityHeaders`, which is applied at `/:path*` and would have put `no-store`
on every immutable asset under `/_next/static/**`.

## Verdicts

| Finding | Severity | Verdict | Evidence |
|---|---|---|---|
| CSP, HSTS, XFO, XCTO, Referrer, Permissions, COOP, CORP, X-Powered-By, og:image, skip link (11) | medium–info | **Already fixed — needed shipping** | All committed in round one; the live site was pre-branch. PR #72 |
| Sensitive page is cacheable | medium | **Fixed, at the real cause** | Sign-in HTML is a blank form. `/api/v1/*` sent no `Cache-Control` at all — see above |
| Missing skip link | low | **Fixed — deeper than reported** | Round one covered `AppShell` only. `CenteredShell` rendered **no `<main>` at all**, so sign-in, syncing, Telegram setup and add-school had no landmark, not merely no link to one |
| No real 404 | low | **Fixed — the real gap, not the reported one** | Anonymous `/x` → 307 → sign-in → 200, so the status the scanner saw is still a gate artifact. But there was **no `not-found.tsx` and no `error.tsx` anywhere**: a signed-in parent on a dead link got Next's English 404 inside an RTL Hebrew app, and a render error had no boundary at all — which `.claude/rules/frontend.md` requires |
| No-mail domain not hardened | low | **Fixed** | Null MX and SPF added; see below |
| Brotli not used | info | **Dismissed — re-measured, third time** | br is *larger* than gzip here. Numbers below |
| Render-blocking `polyfills.js` | low | **Dismissed, unchanged** | The tag is `noModule`; module-supporting browsers never fetch it |
| Too many JS files | info | **Dismissed, unchanged** | 16 files over HTTP/2; the report concedes the count matters less |
| Cross-Origin-Embedder-Policy | info | **Omitted, unchanged** | No cross-origin isolation need. ADR-0049 |
| Slow response | info | **Resolved itself** | 1511 ms → 686 ms; dropped from the report |

### Brotli, measured a third time

```bash
A=/_next/static/chunks/polyfills-42372ed130431b0a.js
curl -sS -H 'Accept-Encoding: br'   -o /dev/null -w '%{size_download}\n' "https://mashov.mitya.dev$A"
curl -sS -H 'Accept-Encoding: gzip' -o /dev/null -w '%{size_download}\n' "https://mashov.mitya.dev$A"
```

| Measurement | brotli | gzip | brotli is |
|---|---|---|---|
| Round 1 | 40,550 B | 39,627 B | 2.3% **worse** |
| Round 2, first sample | 40,731 B | 39,627 B | 2.8% **worse** |
| Round 2, re-measured 2026-12-17 | 40,550 B | 39,627 B | 2.3% **worse** |

Three independent measurements, same direction every time: Cloudflare
recompresses at a low quality setting while Next's own gzip is level 6+. The
brotli size varies by ~180 B between samples (Cloudflare's quality level is not
fixed); gzip does not vary at all, because it comes from the origin. There is
nothing here to enable — the zone's `brotli` setting is already `on`.

### DNS, now applied

Approved and executed this round, on zone `mitya.dev`
(`63687f9d656b0269b99c92d5a85e3e4e`):

```bash
dig +short MX  mashov.mitya.dev @1.1.1.1   # 0 .
dig +short TXT mashov.mitya.dev @1.1.1.1   # "v=spf1 -all"
```

No `_dmarc.mashov.mitya.dev`: `_dmarc.mitya.dev` is
`v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s`, and `sp=reject` binds
subdomains.

## What a third report will still say, by design

Two findings persist on purpose, and neither is open work:

- **"No real 404"** — the gate answers before a 404 can happen, anonymously. The
  404 page is real and returns a real 404; a scanner without a session cannot
  reach it.
- **"Render-Blocking Resource"** — the `noModule` polyfill, which no browser
  that can run this app will fetch.

## Found while fixing, round 2

- **The admin surface still has no `<main>`.** `AdminFeedbackPageClient` and
  `AdminFeedbackDetailClient` are standalone by design — no `AppShell`, no
  `CenteredShell`, `dir="ltr"`, English labels — so the landmark fix does not
  reach them. Out of scope here (they are an operator surface, not a parent's),
  but it is the same defect.
- **`global-error.tsx` is still absent.** `error.tsx` covers the route tree,
  which is every page; a root-layout render failure still falls through to
  Next's default. It replaces `<html>` and `<body>` wholesale, so it can use
  neither the shell, the fonts nor the theme bootstrap — its own piece of work.
- **Whether `mashov-api.mitya.dev` needs to be publicly reachable at all.**
  Round one flagged this; this round sharpens it, since the backend being
  directly reachable is exactly why the cache fix had to live there rather than
  in the proxy. Still its own question.

---

# Round 3 — report `a06833d8`, 2026-12-18

Score **76/100** (up from 75): 0 critical, **1 high**, 2 medium, 3 low, 5 info.
Round 2's thirteen fixes are confirmed live — the whole baseline was re-read off
`https://mashov.mitya.dev/auth/sign-in` before this round started.

## The finding behind the findings: every new issue is the round-2 CSP

There was no CSP before round 2, so no scanner could complain about its
contents. Six of the report's findings are new, and five of them are about the
policy itself:

| Finding | What it actually is |
|---|---|
| HIGH `script-src 'unsafe-inline'` | ADR-0049's deliberate debt — accepted on a premise that was false when written |
| MED CSP violation (beacon blocked) | A 9-month-old Cloudflare edge injection the repo cannot see |
| LOW resource load failed | The same beacon, counted twice |
| MED `style-src 'unsafe-inline'` | Load-bearing: dynamic `style` attributes and `srcdoc` `<style>` blocks |
| INFO `default-src` not `'none'` | Genuine, cheap tightening |
| INFO HSTS no `preload` | Already-settled refusal (an apex-wide commitment) |

## Verdicts

| Finding | Severity | Verdict | Evidence |
|---|---|---|---|
| `script-src 'unsafe-inline'` | **high** | **Fixed — at the premise, not just the directive** | ADR-0049 said `dangerouslySetInnerHTML` "appears twice, both with content this repo generates". `git grep` at `dc583d1` finds **five**, three of them school-authored HTML through DOMPurify. Per-request nonce; see ADR-0051 |
| CSP violation — beacon refused | medium | **Fixed at the real cause: the injector, not the policy** | Cloudflare Web Analytics has injected `static.cloudflareinsights.com/beacon.min.js` at the edge since 2026-03-20. Turned off for this host only; see below |
| Resource load failed | low | **Same beacon** | One cause, two findings |
| `style-src 'unsafe-inline'` | medium | **Open, with evidence** | Dynamic `style` attributes (`SyncingPageClient.tsx:259`, `TimetableDayAgenda.tsx:137`, `TimetableWeekGrid.tsx:61`) are unhashable by construction, and `blob-actions.ts` builds `srcdoc` documents whose `<style>` blocks inherit this policy. Its own change — ADR-0051 |
| `default-src` not `'none'` | info | **Fixed** | `default-src 'none'` plus an explicit `media-src 'none'`. `default-src` is a fallback, so `'self'` was a standing permission for every directive nobody named |
| HSTS without `preload` | info | **Refused, unchanged** | Submitting `mitya.dev` to the preload list binds all 15+ subdomains, two of them unproxied. Not this app's commitment to make |
| No real 404 | low | **Dismissed, unchanged — re-measured** | Still a gate artifact, re-measured 2026-12-18 (below) |
| Render-blocking `polyfills.js` | low | **Dismissed, unchanged** | Still `noModule`; still never fetched by a browser that can run this app |
| Too many JS files | info | **Dismissed, unchanged** | 16 unique `/_next/static/*.js` over HTTP/2, 2026-12-18 |
| Brotli not used | info | **Dismissed — re-measured, fourth time** | Net **+207 bytes** across all 16 files. Numbers below |
| Cross-Origin-Embedder-Policy | info | **Omitted, unchanged** | No cross-origin isolation need. ADR-0049 |

## The beacon: an injector the repo cannot see

The scan's CSP-violation finding is not about our policy being wrong. Zone
`mitya.dev` has Web Analytics with `auto_install: true` and a single rule
`host: *` / `paths: *`, created **2026-03-20**. Cloudflare injects the beacon
into HTML at the edge, the round-2 CSP (shipped 2026-12-17) refuses it, and Web
Analytics has collected nothing since — **silently**, which is the same failure
mode round 1 predicted for a pinned GA collection host.

It is easy to miss because injection keys off the **`Accept` header**:

```bash
curl -sS                          https://mashov.mitya.dev/auth/sign-in | grep -c cloudflareinsights  # 0
curl -sS -H 'Accept: text/html'   https://mashov.mitya.dev/auth/sign-in | grep -c cloudflareinsights  # 1  ← before
```

### Fixed with a Configuration Rule, not a Web Analytics rule

The intent was an exclusive Web Analytics rule for `mashov.mitya.dev`, leaving
the rest of the zone tracked. **That is not possible on this plan** — the
ruleset caps at one rule, reproduced twice:

```bash
cf rum rules create     29b5af13-… --body '{"host":"mashov.mitya.dev",…,"inclusive":false}'
cf rum rules bulk-create --ruleset-id 29b5af13-… --rules '[…two rules…]'
# both: [10012] web_analytics.configuration.api.maxRulesError · 409 Conflict
```

Cloudflare's own documentation names the alternative: *"Configuration rules have
precedence over any Web Analytics rules."* So the exclusion is a **zone
Configuration Rule** in the `http_config_settings` phase — which had no
entrypoint ruleset at all, so nothing was overwritten:

```bash
cf rulesets account-rulesets phases get http_config_settings -z 63687f9d…
# [10003] could not find entrypoint ruleset  ← empty before

cf rulesets account-rulesets phases update http_config_settings -z 63687f9d… --body '{
  "name": "default",
  "rules": [{ "action": "set_config",
              "expression": "(http.host eq \"mashov.mitya.dev\")",
              "action_parameters": { "disable_rum": true } }] }'
# ruleset 694e235d0efd41e3856f5311b8f271d1 · rule 1f0b2ab0190e47e590a1d6fa1319222d
```

Re-measured, and deliberately on both hosts, because "host only" is the whole
point:

```bash
curl -sS -H 'Accept: text/html' https://mashov.mitya.dev/auth/sign-in | grep -c cloudflareinsights  # 0  ← after
curl -sS -H 'Accept: text/html' https://mitya.dev/                    | grep -c cloudflareinsights  # 1  ← still tracked
```

**Why remove it rather than allowlist it.** The app already runs GA4, so the
beacon is duplicate telemetry; and the Web Analytics beacon has no documented
nonce propagation (only the challenge platform and JS Detections do), so under
the nonce it would need its host on `script-src` anyway — re-widening the
directive this round tightened, for telemetry we already have.

**It is a class, not an instance.** Rocket Loader and Email Obfuscation are both
`off`, so Web Analytics was the only edge injector today. Anything Cloudflare
injects is invisible to the repo's unit tests and to the compose stack; this is
the second round running in which the live zone held something no test could
see.

## The dismissals, re-measured 2026-12-18

### "No real 404" — still the gate

```bash
curl -o /dev/null -w "%{http_code} -> %{redirect_url}\n" https://mashov.mitya.dev/this-path-does-not-exist
# 307 -> https://mashov.mitya.dev/auth/sign-in?next=%2Fthis-path-does-not-exist
curl -o /dev/null -w "%{http_code}\n" "https://mashov.mitya.dev/auth/sign-in?next=%2Fthis-path-does-not-exist"
# 200
```

Round 2 added the real `not-found.tsx` and `error.tsx`. An anonymous scanner
still cannot reach either.

### Brotli, measured a fourth time — and the first time it is mixed

```
/_next/static/chunks/1255-….js   br=45221  gzip=46708   -1487   ← brotli wins
/_next/static/chunks/2619-….js   br=3448   gzip=3388      +60
/_next/static/chunks/3455-….js   br=5289   gzip=5052     +237
/_next/static/chunks/3674-….js   br=7795   gzip=7646     +149
all 16 files                     br=187132 gzip=186925   +207   ← net, 0.1% worse
```

Brotli is genuinely better on the one large chunk and worse on every small one,
which is the clearest form yet of the same explanation: Cloudflare recompresses
at a low quality setting while Next's own gzip is level 6+, and the recompression
only pays off once a file is big enough. Net across the page it is still worse,
the zone's `brotli` setting is already `on`, and the edge serves `gzip` anyway
(`content-encoding: gzip`, `cf-cache-status: HIT`). Nothing to do, fourth time.

### `noModule`, COEP, HSTS `preload` — unchanged

```bash
grep -c noModule <(curl -sS -H 'Accept: text/html' https://mashov.mitya.dev/auth/sign-in)   # 1
curl -sSD - -o /dev/null https://mashov.mitya.dev/auth/sign-in | grep -i cross-origin-embedder  # absent
curl -sSD - -o /dev/null https://mashov.mitya.dev/auth/sign-in | grep -i strict-transport
# strict-transport-security: max-age=31536000; includeSubDomains   ← no preload, on purpose
```

## Found while fixing, round 3

- **A dynamic render moves the font preloads into a `Link:` response header.**
  `fonts.spec.ts:35` caught the change on the first full e2e run — two
  `<link rel="preload" as="font">` expected in the HTML, zero received — and it
  was first written up here and in ADR-0051 as a *regression*. It is not: the
  same two entries (hebrew 7336 B, latin 22056 B; latin-ext still excluded) come
  back as `Link: …; rel=preload; as="font"`, which browsers act on earlier than
  a `<head>` tag because the header precedes the first body byte. Corrected
  before merge; `fonts.spec.ts` keeps its original assertion and reads the
  header. **The lesson is the one this file keeps relearning**: a test failing
  is evidence that something moved, not evidence of what it cost.
- **`/favicon.ico` was an anonymous HTML document with no CSP.** Found by review,
  not by the suite — no spec requested it. `config.matcher` excluded it, which
  was harmless while `next.config.ts` sent the policy on `/:path*`; once
  middleware owned the header it was a 404 rendered **through the root layout**
  (there is no `favicon.ico` file, only `favicon.svg`) carrying no policy, and
  with nothing overwriting the inbound `content-security-policy` request header
  Next reads its nonce from. Measured: 26 injected `<script>` tags stamped with a
  client-supplied nonce. The matcher now excludes only `_next/static` and
  `_next/image`, and an e2e case covers it.
- **Next trusts an inbound `content-security-policy` request header.** It is how
  the nonce reaches the renderer, which means a client could otherwise choose
  the nonce. `middleware.ts` overwrites it before any branch;
  `middleware.test.ts` asserts that specifically.
- **`global-error.tsx` and the admin surface's missing `<main>`** — both still
  open, both carried over from round 2, unchanged by this round.

## What a fourth report will still say, by design

- **"No real 404"** and **"Render-Blocking Resource"** — unchanged from round 2's
  list, for the same two reasons.
- **`style-src 'unsafe-inline'`** — genuine, and its own piece of work.
- **HSTS without `preload`** — an apex-wide commitment this app does not get to
  make for 15 subdomains.

# Round 3: close the HIGH at its real cause — nonce the script-src

Source: user-provided plan, 2026-12-18. Spec: docs/ops/scan-findings-2026-12.md
(rounds 1 + 2 verdicts) + codequalitycheck.com report a06833d8 (2026-12-18, 76/100).

Every new finding in round 3 is a consequence of the CSP that shipped in round 2.
The HIGH (`script-src 'unsafe-inline'`) rests on a premise ADR-0049 asserted and
`git grep` disproves: five `dangerouslySetInnerHTML` sites, three of which parse
school-authored HTML from Mashov through DOMPurify. `'unsafe-inline'` is exactly
and only what re-enables the realistic bypass payloads (inline event handlers,
`javascript:` URLs), so it is the control between a DOMPurify bypass and a
parent's session cookie on /inbox.

## Task 1 — Stop the beacon being injected on this host (zone-side, no code)
Cloudflare Web Analytics (`auto_install: true`, rule `host: *` / `paths: *`,
created 2026-03-20) injects static.cloudflareinsights.com/beacon.min.js at the
edge, keyed off the `Accept` header. The round-2 CSP refuses it, so Web Analytics
has collected nothing since 2026-12-17 — silently. Add an exclusive rule for
`mashov.mitya.dev` in ruleset 29b5af13-478c-4bb9-99ac-17105dc496b1, leaving the
rest of the zone tracked. The app already runs GA4 (duplicate telemetry), and the
beacon has no documented nonce propagation, so under Task 3 it would need its host
allowlisted on `script-src` — re-widening the directive we are tightening.
Interfaces: produces nothing for later tasks; removes the need to widen script-src.
Expected: `curl -sS -H 'Accept: text/html' https://mashov.mitya.dev/auth/sign-in
| grep -c cloudflareinsights` goes 1 -> 0. No deploy needed.

## Task 2 — `default-src 'none'` + explicit `media-src 'none'`
Every fetch directive the app uses is already enumerated; the only one falling back
to `default-src` is `media-src`, and grep finds no `<video>`, `<audio>` or
`new Audio` in frontend/src. In frontend/src/lib/security-headers.ts set
`default-src 'none'` and add `media-src 'none'` so the policy states it.
Interfaces: produces the directive list Task 3's builder splits.
Expected: unit cases in security-headers.test.ts red then green.

## Task 3 — Nonce-based script-src; removes 'unsafe-inline'
Verified against the installed Next 15.5.29:
node_modules/next/dist/server/app-render/app-render.js:109 reads
`content-security-policy` off the REQUEST and extracts the nonce via
get-script-nonce-from-header.js (`script-src` first, `default-src` fallback), then
stamps it on every script it injects, including the `self.__next_f.push(...)`
flight chunks ADR-0049 called unhashable. `@next/third-parties` GoogleAnalytics
accepts a `nonce` prop (dist/google/ga.js:15,30,37).
- frontend/src/lib/security-headers.ts: split into a shared base and a
  `cspFor({ nonce })` builder. Keep the `isDevServer` `'unsafe-eval'` arm and every
  commented `blob:`/`data:` source exactly as it is — those notes are load-bearing.
- frontend/src/middleware.ts: mint a nonce per request, set it on the REQUEST
  headers via `NextResponse.next({ request: { headers } })` so Next picks it up, and
  set the document CSP on the RESPONSE. Reuse the existing isPublicPath structure.
- frontend/src/app/layout.tsx: `const nonce = (await headers()).get('x-nonce')`,
  pass it to the theme bootstrap <script>, the ld+json <script>, and
  <GoogleAnalytics nonce={...}>.
- frontend/next.config.ts: REMOVE Content-Security-Policy from the `/:path*` rule —
  two policies are enforced as their intersection. Static assets keep the other
  seven headers; a CSP on a JS file governs nothing.
Accepted cost: reading headers() in the root layout opts every page route out of
static generation (15 of 17 prerender-manifest entries). /sitemap.xml and
/opengraph-image do not use the root layout and keep their prerender. /auth/sign-in
is already cf-cache-status: DYNAMIC and no-store, so only Next's own full-route
cache is lost. These shells are thin wrappers around client components.
Interfaces: consumes Task 2's directive list. The `security-headers.test.ts:119`
`'unsafe-inline'` assertion is INVERTED in this task, not earlier.
Expected: unit suite green; exactly one CSP header live.

## Task 4 — E2E: the contract this changes
- tests/e2e/security-headers.spec.ts: assert the live CSP carries `'nonce-...'`,
  carries no `'unsafe-inline'` on script-src, and that TWO CSP headers are never
  sent. Keep the blob:/data: preview assertions and the `'unsafe-eval'` /
  `upgrade-insecure-requests` negatives untouched.
- A browser-level test is what actually proves it: load /inbox, assert zero CSP
  violations in the console, and assert the theme bootstrap ran (no light-mode
  flash) — a nonce that fails to reach it breaks dark mode before paint, and no
  header assertion would catch that.
Interfaces: consumes Task 3's middleware + layout.
Expected: the FULL e2e suite, not a narrowed selection. `upgrade-insecure-requests`
cost 304 of 377 tests while every header assertion passed, because `request.get()`
ignores CSP. The signal lives in the browser-driving specs.

## Task 5 — Documentation
- docs/adr/ADR-0051: supersedes the script-src decision in ADR-0049 — the premise
  was wrong, the `git grep` that shows it, why event handlers are the vector, what
  the prerender cost measured out to.
- ADR-0049 status -> "Superseded in part by ADR-0051". Do NOT rewrite its body; it
  is a dated record.
- docs/ops/scan-findings-2026-12.md: append Round 3 in the established shape —
  verdict table, dismissals with their commands, "found while fixing". Re-affirm
  with today's evidence: no-real-404 (`307 -> /auth/sign-in?next=... -> 200`),
  the noModule polyfill, 17 JS files over HTTP/2, brotli, COEP, HSTS preload.
Interfaces: consumes the measurements taken in Tasks 1-4.
Expected: npm run lint clean.

## Global constraints
- Each numbered task is its own commit; the branch ships as one PR, because the
  e2e suite only means something with the whole policy in place.
- Deployment is Coolify tracking master and CI has no deploy job. After merge,
  re-run the production curls before calling any of this done.

## Out of scope, named so it is not forgotten
- `style-src 'unsafe-inline'` (MEDIUM) stays, with evidence: SyncingPageClient.tsx:259
  (`width: ${progressPercent}%`), TimetableDayAgenda.tsx:137 and
  TimetableWeekGrid.tsx:61 (a colour Mashov chooses) are DYNAMIC style attributes —
  unhashable by construction — and blob-actions.ts builds srcdoc documents whose
  <style> blocks inherit this policy. Removing it means moving those to CSS custom
  properties and nonce'ing the print frame's styles: its own change, with its own
  regression surface in the attachment path.
- global-error.tsx and the admin surface's missing <main>, both carried over from
  round 2.

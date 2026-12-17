# ADR-0050: Every API Response Is `no-store` Unless a Handler Says Otherwise

- **Date**: 2026-12-17
- **Status**: Accepted
- **Deciders**: User, Backend agent, Frontend agent
- **Related**: [ADR-0049](0049-frontend-security-headers.md) — the same scan, and the same "fix it in the container, not on the zone" reasoning; [ADR-0048](0048-staleness-is-revalidated-against-a-server-data-version.md) — the `no-store` on `/sync/data-version` that this decision makes redundant

## Context and Problem Statement

A second codequalitycheck.com scan (`7ce1be8f`, 2026-12-16) raised a new medium:
*Sensitive Page Is Cacheable*, against `/auth/sign-in`. Taken literally the
finding is thin — that page's HTML is a blank form, and recovering it from a
cache leaks nothing.

Asking the same question of the surfaces the scanner **cannot authenticate to
reach** produced a much worse answer:

```bash
curl -sSD - -o /dev/null https://mashov-api.mitya.dev/api/v1/auth/schools
# etag: W/"54889-…"     ← present
# cache-control:         ← ABSENT
```

`helmet()` sets no `Cache-Control`. A `grep` across the backend found exactly
one `setHeader('Cache-Control')` — on `GET /sync/data-version`, a plain JSON
endpoint (there is no SSE route in this backend; `grep` for `@Sse` and
`text/event-stream` finds nothing). And a response that
carries a validator (`ETag`) with no freshness directive is **storable**: a
browser may write it to disk and reuse it after revalidation.

`frontend/src/app/api/v1/[...path]/route.ts:121` rebuilds its response from
`new Headers(upstream.headers)` and strips only hop-by-hop headers plus
`content-encoding`/`content-length`, so the *absence* of `Cache-Control`
propagated intact to the browser.

The consequence is not abstract. This app's responses are a named child's
grades, homework, behaviour records and private messages from their teachers.
On a shared device — a family laptop, a library machine — those bytes could
outlive the session that fetched them, in the on-disk HTTP cache, reachable
without any credential.

No external scanner will ever report this, because reaching any of those
endpoints requires a session.

## Decision Drivers

- The data is a child's, and the shared-device case is the realistic one.
- A per-endpoint fix can be forgotten; the failure mode of forgetting is silent.
- Whatever is chosen must cover `mashov-api.mitya.dev` directly, not only
  through the frontend proxy — the API has its own public hostname.
- Nothing may break `GET /sync/data-version`, which already depends on
  `no-store`.

## Considered Options

1. **`no-store` on every backend response by default**, with handler-level
   opt-out.
2. **`no-store` per endpoint**, annotated where the data is sensitive.
3. **Fix it in the frontend proxy**, which every browser request passes through.
4. **`private, no-cache`** instead of `no-store`.

## Decision Outcome

**Option 1** — a plain `noStore` middleware in
`backend/src/common/middleware/cache-control.middleware.ts`, applied in
`main.ts` by `app.use(...)` immediately after `app.use(helmet())` and before
`setGlobalPrefix`, so it covers `/health` as well as `/api/v1/**`.

```
Cache-Control: no-store
```

### Why `no-store` and not the weaker tokens

This is the correction the scan report itself spells out, and the distinction is
the entire point:

| Token | What it actually does | Why not |
|---|---|---|
| `no-cache` | Permits **storage**; only forces revalidation before reuse | The bytes still reach the disk, which is the part that matters on a shared device |
| `private` | Bars **shared** caches | Says nothing about the browser's own disk cache — the one in question |
| `no-store` | Forbids writing the response down at all | ✅ |

`no-store` alone, not the `no-cache, no-store, must-revalidate` incantation:
`no-store` already forbids storage, which makes the other two unreachable.

### Why at the backend and not in the proxy (option 3)

`mashov-api.mitya.dev` is publicly reachable on its own hostname. A proxy-only
fix would leave the direct host exposed to anyone who holds a session cookie and
knows the URL. Fixing the backend covers **both** paths, because the proxy
copies upstream headers wholesale — the same mechanism that propagated the bug.

### Why blanket and not per-endpoint (option 2)

Per-endpoint is the more surgical choice and the wrong one here, because the two
failure modes are not symmetric:

- **Forgetting an opt-out** (blanket default) costs an endpoint its HTTP
  caching. Nothing in this app notices: TanStack Query caches in memory on the
  client, and the proxy sets `accept-encoding: identity`, so no CDN layer is
  deriving a benefit to lose. The cost is approximately zero.
- **Forgetting an annotation** (per-endpoint) leaks a child's data to a disk
  cache, silently, with no test and no scanner that can catch it. That is
  exactly how the current state came about.

A default whose failure mode is "slightly less caching" beats one whose failure
mode is "a new endpoint leaks by omission."

## Consequences

### Positive

- No endpoint, present or future, can be cacheable by omission — with one
  exception class, found in production on the day this shipped and closed the
  same day. See the amendment below.
- One place to read the policy, one place to change it.
- `/health` is covered too, so a monitor never reads a stale status.

### Negative — and these are the lasting ones

- **Every future endpoint inherits this**, including one that would genuinely
  benefit from an HTTP cache (a public school list, a static asset served
  through the API). Such an endpoint must now opt out *explicitly*, by calling
  `res.setHeader('Cache-Control', …)` in its handler. This works because the
  middleware runs before the handler, but it is a thing a future author has to
  know — which is why this ADR exists rather than just a code comment.
- **`sync.controller.ts:500` is now redundant.** It is kept, not deleted: the
  comment there says it is load-bearing, it was added for a measured reason
  (without it the data-version probe reports "no change" forever), and if a
  later ADR reverses this posture that route would silently lose a guarantee it
  depends on. A comment now records that it is redundant rather than wrong.
- **Conditional requests stop being useful** on API responses. `no-store`
  forbids storage, so a browser has nothing to revalidate against and the
  `ETag` helmet-adjacent middleware still emits goes unused. That costs
  bandwidth on repeat fetches of unchanged data — accepted, because TanStack
  Query is what actually prevents repeat fetches here, in memory, and it is
  unaffected.

### Verification

- `cache-control.middleware.spec.ts` — the token is `no-store`, `next()` is
  called, and the header is set *before* the handler runs, which is what makes
  the opt-out possible.
- `tests/e2e/security-headers.spec.ts` asserts `no-store` on an `/api/v1/**`
  response through the proxy, since the proxy copying upstream headers is the
  only reason a backend-side fix reaches a browser at all.

## Amendment, 2026-12-17: the gate answers before the backend does

Measured on production within the hour of deploying this ADR's change:

```
curl -sSD - https://mashov-api.mitya.dev/api/v1/sync/data-version → 401, cache-control: no-store
curl -sSD - https://mashov.mitya.dev/api/v1/sync/data-version     → 401, NO cache-control
```

The decision above is stated at the backend, and the proxy route copies upstream
headers, so "every API response" holds for everything the *backend* answers.
It does not hold for a response the **frontend generates itself**:
`frontend/src/middleware.ts` returns its own 401 for an unauthenticated
`/api/*` request, and its own 307 to sign-in for a page. Neither request ever
reaches the backend, so there was no upstream header to copy. The absent `etag`
was the tell.

**Severity, stated honestly:** low. RFC 9111 §4.2.2 lists neither 401 nor 307
among the heuristically cacheable statuses, so no conforming cache should have
stored either response even without a directive, and the 401's body is a
constant that names no child. What was actually wrong was the gap between what
this ADR claimed and what the wire said — and a claim that is 95% true is worse
than one that is explicit about its edge, because the next person measures the
claim, not the code.

**Why no test caught it.** Every project in `playwright.config.ts` sets
`userAgent: 'mashov-e2e-browser'` and `x-mashov-e2e-auth-bypass: 1`, so every
request in the e2e suite takes the bypass branch at the top of `middleware.ts`
and never reaches the unauthenticated gate below it. The suite was blind to
that branch by construction, not by oversight. The regression tests added with
this amendment use a bare `fetch`, not a Playwright request context. That is
not a style preference: `playwright.request.newContext()` picks up state from
the project's `use` block, and two rounds of overriding the parts that could be
named still arrived at the gate having been passed — in CI the 401 came back
carrying an upstream `etag` and `/home` answered 200, while the same assertions
passed locally and against production, where `ENABLE_E2E_AUTH_BYPASS` is unset.
`fetch` has no cookie jar and no relationship to the config, which is the whole
requirement. Moving these tests back onto a fixture produces a green test that
proves nothing.

`NextResponse.next()` is deliberately left alone: a header set there would
apply to every authenticated page and asset that passes the gate, which is the
`/_next/static/**` mistake this ADR already refused once for the global
`next.config` rule.

# ADR-0048: Staleness Is Revalidated Against a Server Data Version

- **Date**: 2026-11-29
- **Status**: Accepted
- **Deciders**: User, Frontend agent, Backend agent
- **Relates to**: [ADR-0028](0028-refresh-completion-envelope.md), [ADR-0025](0025-school-year-history-window.md)

## Context and Problem Statement

Parents were reading data the server already knew was superseded, in three
unrelated ways.

**After login.** The `QueryClient` is a module singleton, so it survives
client-side navigation, and no login path reset it. Signing in landed on a Home
rendered from the *previous* parent's `['dashboard']`, `['children']` and
`['child-*']` entries, every one still inside its `staleTime`.

**After coming back to a tab.** `refetchOnWindowFocus: true` was global, but
TanStack only refetches on focus once a query is already *stale* — and every
content query carried a per-query `staleTime` of 60s to 30 minutes. The global
setting was a no-op for exactly the data the parent came back to look at.

**After a sync.** `POST /sync/refresh` ran a task set that omitted `grades` and
`message_board`, so pressing רענן נתונים genuinely could not bring in a new
mark. And the client's own post-sync invalidation named three keys, one of
which (`['feed']`) no query had used since the feed page was removed: an
invalidation of a dead key is a silent no-op **that reads as coverage**, which
is most of why this survived review.

The first and third are plain bugs with plain fixes (reset the cache on login;
invalidate what a sync actually changed). The second is a design question, and
the obvious answer is wrong.

Lowering `staleTime`, or relying on focus revalidation, can only **trade**
staleness against load. Our tab-switching parent would pay N content requests
against our own Postgres — and, through `SyncOnReadService`, potentially
against Mashov — on every switch, to discover that nothing had changed. The
values those queries carry today were chosen to avoid precisely that.

What makes a third option available is that the server **already** records,
per source, when it last synced successfully (`sync_run`). "Did anything
change?" is one small indexed query. "Refetch everything in case it did" is
not.

## Decision

The client polls `GET /api/v1/sync/data-version` — one digest of the newest
successful sync per **base** source — and invalidates only the query families
whose source actually moved. Nothing changed means zero content refetches.

Three choices inside that are invisible from the code and each had a live
alternative, which is why they are recorded here.

### Granularity is base source, and the reason is privacy, not payload

`sync_run.source` keys are per-student (`grades:<guid>`) and per-connection
(`mail_counts:<connId>`). They are folded to the base name before anything
leaves the service.

The read admits cron-written runs — `householdConnectionId IS NULL`, the
branch-wide NULL rule that every `@Cron` entrypoint depends on — so a raw
per-student map would carry **other households'** `homework:<guid>` keys.
`source-health` contains that same leak by intersecting against
`student_connection` (`SettingsService.studentGuidsIn`), which costs a query
per request and so defeats the one property this endpoint is built on. Base
source reports no guids at all.

The payload argument is secondary but real (17 bases ≈ 600 bytes against 50+
entries), and the client gains nothing from the finer grain: invalidating
`['child-grades']` refetches only the *mounted* child's query, because an
unmounted sibling's is inactive and is merely marked stale.

### A `refreshing` hint, even though `/sync/status` exists

Version-only polling has a hole: a tab that focuses *mid*-refresh sees an
unchanged map, concludes nothing changed, and stops looking — and the refresh
then lands with nobody watching. `refreshing` is true while any in-scope
envelope is `running` and not stale, computed from the same
`RefreshProgressService.read()` + `.isStale()` pair `getStatus` already makes.

It is explicitly a *keep polling* hint and does **not** reimplement
`PHASE_RANK`. `/sync/status` stays the authority on phase and progress. Two
tables that disagreed is the failure `source-policy.ts` exists to prevent, and
duplicating the phase ranking here would be the same mistake in a new place.

### A cache on a read path

A refocus is N tabs firing at once. A 5-second Redis cache
(`sync:dataversion:<userId>:<schoolId ?? all>`) collapses that burst into one
database round trip and caps one user at ~12 reads a minute. That cap is the
cache's and only the cache's: `ThrottlerGuard` runs before the handler, so a
cached answer costs exactly as much throttle budget as a computed one, and
`@Throttle` keys on IP like every other route here — a school's worth of
parents behind one NAT share one budget, which is why the limit is set from
the client's own polling cadences rather than from the database cost. Five
seconds is below perceptible staleness, and a 5-second-stale `refreshing` flag
is harmless. Both the read and the write of it are wrapped
and fall through to a live compute: Redis must never fail this endpoint.

The post-refresh path deliberately does not depend on it — `useSyncRefresh`
invalidates content directly rather than waiting for the probe to notice.

### Supporting decisions

- **Never a 500.** A failed read answers `200` with `sources: {}` and the
  sentinel `version: 'v1-unavailable'`. A *sentinel* rather than the empty
  map's own digest, because an empty map is a valid answer meaning "nothing has
  ever synced" — returning it on a hiccup would look like "everything was
  deleted" and trigger a client-wide invalidation storm. It is stable, so
  repeated failures do not thrash either.
- **No linked school is `200` with `connectionCount: 0`**, not a 404. The
  client polls this before a connection exists, exactly as `getStatus` answers
  `idle` for the same case.
- **`DataVersionService` is a provider, not a private controller method.**
  `sync.controller.spec.ts` installs a `Proxy` on `prisma.syncRun` that throws
  on any property access, enforcing ADR-0028's guarantee that `getStatus` never
  touches that table. This endpoint must. Injecting the reader keeps the guard
  intact and keeps the spec honest.
- **`Cache-Control: no-store`.** Without it the proxy can serve a stale
  version and the probe reports "no change" forever: a staleness bug inside the
  fix for staleness.
- **The global `refetchOnWindowFocus` becomes `false`**, `true` only on the
  probe. It was already inert — but only by accident, because every query
  happened to carry a `staleTime`. The next hook written without one would
  silently become a second, untargeted revalidation path racing the probe.
  Flipping the default makes "the probe is the only focus-driven revalidation
  path" an invariant, enforced by a test asserting the string appears in
  exactly one file.
- **Per-query `staleTime` values are all kept.** They have a second job the
  probe does not do — bounding *mount-time* refetching, which matters because
  the App Router remounts page components on every route change — and they are
  the backstop for when the probe is unavailable. The feature must degrade to
  today's behaviour, not to worse than it.

## Considered Alternatives

### Lower `staleTime` globally, or rely on focus revalidation

Rejected. It only moves the trade-off: one ~200-byte request per focus becomes
N content requests per focus, per tab. It also cannot distinguish "the parent
came back" from "something changed", which is the distinction the whole problem
turns on.

### Per-endpoint ETag / `If-None-Match`

Rejected. A 304 is still a round trip **per page**, so a parent on the child
workspace pays one per mounted query instead of one in total. There is also no
cheap per-page validator: computing an ETag for `/children/:guid/grades` means
doing most of the read first.

### SSE or websocket push

Rejected. ADR-0028 already rejected SSE under this proxy — it buffers and the
slow-path budget is 90 seconds — and nothing about that has changed. A push
channel is also a connection per open tab held open all afternoon, which is a
larger standing cost than a 200-byte request every five minutes.

### Per-student granularity

Rejected, for the privacy reason above. It would re-open a leak that
`source-health` only contains with a query this endpoint cannot afford, and buy
the client nothing.

### Fold the version into `GET /sync/status`

Rejected. That endpoint's guard test forbids it from touching `sync_run`, which
this read must do; and it is polled on a 2-second interval by the first-login
screen, where a `sync_run` read per poll is exactly the cost ADR-0028 removed.

### Widen the `login` task set under a new name

Not an ADR-sized decision, recorded here only because it is adjacent. `grades`
and `message_board` were added to the existing `login` set rather than to a new
`refresh` set.

The set has **two** producers, and both want the same thing: `POST
/sync/refresh` (which is also what the first-login screen calls — it has no
backend entrypoint of its own) and `SchoolLinksService`'s fire-and-forget
refresh when a school is linked. "Every fast-moving source a page reads from
our own tables" is the right content for both, so splitting them would buy
nothing, and would mean either a client-controlled cost knob (`?set=`) on a
throttled POST or a second set differing from the first by two rows.

The add-school path therefore gains the same two sources, which is wanted: a
newly linked school has marks and notices before the parent lands on
`/children` and opens those tabs. The cost is the same two upstream GETs per
child, inside a refresh that already runs its non-roster tasks under one
`Promise.all`.

The parameter change itself lives in `docs/api-contract.md` and in the
policy-row comments.

## Consequences

**Good**

- A tab-switching parent costs one ~200-byte request per 30 seconds at worst,
  and zero content requests when nothing has changed.
- A parent who leaves a tab open sees a new grade within five minutes without
  touching anything.
- The post-sync and post-login cases are fixed by the same source map, so the
  five hand-rolled copies of "everything a sync can change" collapse into one
  table — which a test now holds against the keys hooks actually query.
- First login also fetches grades and notices now, which is why the grades tab
  used to be empty on a parent's first visit.

**Bad / accepted**

- `releases`, `schoolActivities` and the two lesson-plan pages read **live**
  from Mashov, not from the tables their sync tasks fill. Their sources do
  advance, so mapping them is right and an invalidation of a live read is
  harmless — but a live read can change without any source advancing, so the
  probe cannot promise freshness for those four. Nothing in the design pretends
  otherwise.
- The watcher's baseline is a module singleton
  (`lib/data-version-baseline.ts`), not component state. It has to be, because
  `DataVersionWatcher` never unmounts and two paths outside it must move it:
  `resetSessionCache` clears it so a second parent's first answer is not
  diffed against the first parent's version, and `useSyncRefresh` clears it so
  the families it has just refetched by hand are not marked stale a second
  time by the probe. The cost is that any suite mounting the watcher has to
  clear it between tests.
- The probe's answer can be up to 5 seconds stale, including its
  `connectionCount` immediately after a school is linked.
- A background probe deliberately cannot sign anyone out: it passes
  `treat401AsAnswer`, so a session expiring in a parked tab does nothing until
  the parent's next real interaction. That ordering is intentional — a
  background request must not be what ejects someone — but it does mean a
  parked tab can show stale data under a dead session.

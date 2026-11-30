# API Contract: Mashov School Parent Command Center

**Version:** Phase 1 (implemented) + Phase 2 (planned)
**PRD source:** `docs/prd/PRD-current.md` (v2 active)
**Status:** Phase 1 endpoints `implemented`; Phase 2 endpoints `planned`
**Auth:** Phase 1 = no auth. Phase 2 = all `/api/v1/*` require session cookie except auth endpoints and `/health`

> This table is the source of truth for backend and frontend agents. Update it when routes change. All paths use the `/api/v1` prefix. All IDs are UUIDs (strings). All timestamps are ISO 8601 UTC. Pagination uses `page` + `limit` with the standard envelope.

---

## Standard Response Envelopes

### Success (list with pagination)
```json
{
  "data": [...],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 143,
    "totalPages": 8
  }
}
```

### Error
```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Student not found",
    "details": []
  }
}
```

---

## Endpoints

| Method | Path | Auth? | Request Body / Query Params | Response Body | Status Codes | Status |
|--------|------|-------|----------------------------|---------------|-------------|--------|
**Phase 2 auth note:** All Phase 1 endpoints below change from `Auth: No` → `Auth: Yes` in Phase 2. Status changes to `changed`. The `/health` endpoint remains unauthenticated.

### Phase 2 — New Auth & Connection Endpoints

| Method | Path | Auth? | Request Body / Query Params | Response Body | Status Codes | Status |
|--------|------|-------|----------------------------|---------------|-------------|--------|
| GET | `/api/v1/auth/schools` | No | — | `Array<{ semel: number, name: string, years: number[] }>` | 200, 502 | implemented |
| POST | `/api/v1/auth/login` | No | `{ semel: number, username: string, password: string }` | `{ ok: true, isFirstLogin: boolean }` (sets httpOnly session cookie) | 200, 400, 401, 422, 429, 502 | implemented |
| DELETE | `/api/v1/auth/session` | Yes | — | `{ ok: true }` | 200, 401 | implemented |
| GET | `/api/v1/auth/me` | Yes | — | `{ mashovUserId: string, username: string, displayName: string, childrenCount: number, schools: MeSchool[] }` | 200, 401 | implemented |
| POST | `/api/v1/feedback` | Yes | `{ subject: FeedbackSubject, subjectOther?: string, contactEmail?: string, content: string, pagePath?: string, viewportWidth?: number, viewportHeight?: number, appVersion?: string }` | `{ data: { id: string, subject: string, createdAt: string } }` | 201, 400, 401, 429 | implemented |
| GET | `/api/v1/admin/feedback` | Operator | `filter=all\|new\|awaiting` (default `all`), `page` (default 1), `limit` (default 20, max 100) | `{ data: AdminFeedbackListItem[], pagination: { page, limit, total, totalPages } }` | 200, 400, 403 | implemented |
| GET | `/api/v1/admin/feedback/:id` | Operator | — | `{ data: AdminFeedbackDetail }` | 200, 403, 404 | implemented |
| POST | `/api/v1/admin/feedback/:id/response` | Operator | — | `{ data: AdminFeedbackDetail }` | 200, 403, 404 | implemented |

### Phase 2 — In-app Mashov auth: MFA, recovery, credential setup

Mashov can refuse a correct password for five different reasons, each of which
used to surface as "wrong password" and a dead end. These routes are the in-app
answer to each. Rationale and trade-offs: [ADR-0042](adr/0042-in-app-mashov-auth-surface.md).

| Method | Path | Auth? | Request Body / Query Params | Response Body | Status Codes | Status |
|--------|------|-------|----------------------------|---------------|-------------|--------|
| POST | `/api/v1/auth/mfa-challenges/:challengeId/code` | No | `{ method: "email" \| "sms" }` | `{ ok: true }` | 202, 400, 422, 429, 502 | implemented |
| POST | `/api/v1/auth/mfa-challenges/:challengeId/session` | No | `{ semel: number, username: string, password: string, code: string }` | `{ ok: true, isFirstLogin: boolean }` (sets httpOnly session cookie) | 200, 400, 422, 429, 502 | implemented |
| POST | `/api/v1/auth/credential-recoveries` | No | `{ semel: number, idNumber: string, channel: "email" \| "sms", destination: string }` | `{ recoveryId: string, requiresSecondChannel: boolean, channel: "email" \| "sms" }` | 202, 400, 429, 502 | implemented |
| POST | `/api/v1/auth/credential-recoveries/:recoveryId/password` | No | `{ code: string, secondCode?: string, newPassword: string }` | `{ ok: true, username?: string }` | 200, 400, 422, 429, 502 | implemented |
| POST | `/api/v1/auth/credentials` | No | `{ semel: number, username: string, password: string, newPassword?: string, newUsername?: string, challengeId?: string }` | `{ ok: true, isFirstLogin: boolean }` (sets httpOnly session cookie) | 200, 400, 409, 422, 429, 502 | implemented |

Three conventions hold across all seven, and each is load-bearing rather than
stylistic.

**None of these routes may answer 401 — ever.** `apiFetch`
(`frontend/src/api/client.ts`) hard-redirects to `/auth/sign-in` on any 401
whose code is not `INVALID_CREDENTIALS`. A 401 from any route here would throw
the parent off the very screen carrying their one-time code, mid-sign-in.
Failures are 400, 409, 422, 429 or 502. `POST /auth/credentials` reports a
rejected *current* password as `400 INVALID_CREDENTIALS` for this reason, not
401.

**Recovery takes a destination; the code flows do not.** `POST /credential-recoveries`
requires a `destination` — the email address or mobile number — because Mashov's
own form asks the parent to type it and refuses unless it matches what the
school holds. The MFA route takes no destination at all: there, Mashov sends to
the contact it already has. The difference was captured on
2026-11-24 and is the reason recovery never delivered a code before that date:
we sent a boolean `email: true` where Mashov wanted the address, so it answered
400 and sent nothing while our 202 said "check your email". A destination the
school does not hold is refused upstream and folded into the same 202 as an
unknown ID — telling the parent "that is not your address" would answer the
enumeration question this route exists to refuse.

**The 202s are anti-enumeration, not asynchrony.** `POST /credential-recoveries`
answers 202 with a `recoveryId` for an unknown ID number exactly as it does for
a real one — byte-identical body, same Redis state shape — because anything
else turns the route into an oracle for "does this national ID belong to a
parent at this school". The fabricated recovery is marked `poisoned`
server-side and fails at step 2 like a wrong code. `/mfa-challenges/:id/code` is 202 because the code is sent by Mashov, not by
us, so we cannot report delivery.

**`:challengeId` and `:recoveryId` are not authorisation.** Mashov issues the
`challengeId` in the 403 that opens the challenge; the one-time code is what
authorises. Both are rate-limited on their own key as well as per IP, because
anyone holding a `challengeId` could otherwise text a victim repeatedly.

#### Failures, with the Hebrew the parent sees

Copy lives in `frontend/src/lib/authErrors.ts`; the code union is
`AuthErrorCode` in `frontend/src/types/api.ts`. An unknown code falls back to a
generic message, so the frontend degrades safely if the backend ships first.

| Code | HTTP | Meaning |
|---|---|---|
| `MFA_REQUIRED` | 400 | Mashov wants a one-time code. Carries `challengeId`; without it the parent reaches a screen that knows a code is needed and has no handle to ask for one. |
| `INVALID_MFA_CODE` | 400 | The code was wrong. Only ever at the verify stage. |
| `MFA_CODE_EXPIRED` | 400 | The code or the challenge expired. Ask for a new one. |
| `MFA_SEND_REFUSED` | 422 | Mashov refused to send a code. **Not** a code error — at the send stage no code exists yet. |
| `MFA_RESEND_TOO_SOON` | 429 | Mashov's own resend brake. |
| `MFA_CONTACT_MISSING` | 422 | Mashov holds no email or phone for the account. Nothing we can retry. |
| `PASSWORD_CHANGE_REQUIRED` | 400 | Password correct, but Mashov will not let the parent in until they replace it. Routes to `/auth/complete-setup`. |
| `CREDENTIALS_SETUP_REQUIRED` | 400 | Same, for a username Mashov wants set. |
| `USERNAME_TAKEN` | 409 | The requested username already exists in Mashov. |
| `USERNAME_LOCKED` | 429 | Too many username changes. |
| `CREDENTIALS_SETUP_FAILED` | 400 | Mashov did not accept the change. |
| `WEAK_PASSWORD` | 422 | Fails Mashov's own policy. The only auth code carrying `details[]` field errors. |
| `RECOVERY_THROTTLED` | 429 | Mashov is rate limiting recovery for this account. |
| `RECOVERY_SESSION_EXPIRED` | 400 | The 15-minute recovery handle is gone. |
| `INVALID_RECOVERY_CODE` | 400 | Wrong code — **or** a fabricated recovery for an ID Mashov does not know. Deliberately the same answer. |
| `RECOVERY_CODE_EXPIRED` | 400 | The emailed code expired. |
| `RECOVERY_LOCKED` | 429 | Too many wrong codes; the handle is burned. |
| `SECOND_CODE_REQUIRED` | 400 | Mashov sent codes on **both** channels and wants both. Decided server-side, never trusted from the client. |
| `CAPTCHA_REQUIRED` | 422 | Mashov wants a captcha. The UI offers a link out to Mashov's own page rather than pretending to solve it. |
| `RATE_LIMITED` | 429 | Our own per-IP or per-identity budget. |
| `UPSTREAM_ERROR` | 502 | Mashov unreachable, or an answer that did not come from Mashov's API (a proxy ACL or WAF). Never reported as a bad code. |

**Passwordless sign-in was removed, and cannot be added back.** Captured
2026-11-24: Mashov gates `POST /api/user/otp/request` behind a **Cloudflare
Turnstile** token, which only a browser running against Mashov's own sitekey
can mint — a server-side client cannot, and rendering their widget on our
domain to obtain one is exactly what the control exists to prevent. The second
half of the flow we had built did not exist at all: there is no
`POST /api/user/otp`, and the one-time code is submitted as the `password`
field of an ordinary `POST /api/login`. The routes, the service, the ten
`OTP_*` codes and the feature flag are all gone. See
`apis/post-api-user-otp.md` and ADR-0042 §11.

**Status codes here deviate from `.claude/rules/api.md` deliberately.** That
rule says Create → 201 and Delete → 204-no-body. This surface uses 202 for the
two send-a-code routes (see anti-enumeration above), 200 for the two that
mint a session (the response is a cookie plus a flag, not a created resource
the client can fetch), and 200 for `DELETE /auth/session` so the client can
distinguish a real sign-out from a proxy swallowing the request. Noted here
rather than left to disagree silently.

### POST /api/v1/feedback

Write-only **for a parent**. There is still no reply thread and no email sending —
`contactEmail` is a way to reach a parent by hand, not a channel the app operates.

What ADR-0044 left absent now exists, and neither part changes this route. A two-minute cron
outbox (`FeedbackNotifyTask`) delivers one Telegram message per new row, and the operator reads
the reports on `/admin/feedback` through the three `GET`/`POST` routes above. `create()` itself
is untouched: it writes the row and returns, with no send in the request path and no added
latency.

A failed delivery retries up to three attempts and is then retired — **except** when the
failure is about the destination or the credential rather than the row (`chat not found`, a bot
that is not a channel admin or lacks post rights, a wrong token). Those **park** the row: the
error is recorded, no attempt is charged, and it delivers itself once the channel is fixed. So
`notifyAttempts` 0 with a non-null `notifyError` is a real and expected state, and it does not
mean "untried".

Delivery goes out as a **separate bot** from the one that messages parents, and is gated on
both `FEEDBACK_TELEGRAM_BOT_TOKEN` and `FEEDBACK_TELEGRAM_CHAT_ID` — either missing means no
messages, silently. See ADR-0045 §11 and §12.

`subject` is one of seven codes, and the list is the server's (`FEEDBACK_SUBJECTS` in
`backend/src/feedback/feedback.service.ts`). The Hebrew labels live in the client, typed
`Record<FeedbackSubject, string>` so a code added on one side without a label fails `tsc`:

| Code | Label |
|---|---|
| `bug` | תקלה |
| `suggestion` | הצעה לשיפור |
| `data` | נתון שגוי או חסר |
| `account` | התחברות וחשבון |
| `notifications` | טלגרם והתראות |
| `timetable` | מערכת שעות |
| `other` | אחר — and only then is `subjectOther` required (max 80) |

`subjectOther` is **nulled by the server for every other subject**. `whitelist: true` strips
only undecorated properties and `@ValidateIf` merely skips the field, so a stray label would
otherwise persist against a subject it does not belong to.

Field rules: `content` is trimmed before its length check (so whitespace alone is a 400) and
capped at 2000; `contactEmail` is optional and must be an email, max 254; `pagePath` max 200;
`appVersion` max 40; the viewport fields are non-negative integers.

**What the client sends versus what the server captures.** The client sends the page path
(path only — never the query or hash), the viewport, and the build from
`NEXT_PUBLIC_APP_VERSION`. Note the path itself **does** carry a child guid on the child
routes (`/children/<guid>`), deliberately: it is the reporting parent's own child, and
without it a report like "the timetable is wrong" names no child. The server adds, and the client cannot influence:

- the `user-agent` request header, truncated to 512 characters — the one field whose purpose
  is saying what the client actually is;
- `appVersion` from its own build when the client sends none;
- `mashovUserId`, `username` and `displayName` from the caller's `app_user` row, the name
  stripped of its `[child class]` group by `common/parent-name.ts`;
- `schoolsSnapshot` — every **active** connection as
  `{ id, schoolCode, schoolName, label, schoolYear }`, with `label` resolved over the whole
  set, so two schools in one cluster carry both full names rather than one colliding short
  one.

**Which build a row records.** Nothing has to be configured: the client inlines its version
at build time from `next.config.ts`, and the server falls back to its own
(`backend/src/common/app-version.ts`), so `appVersion` is never null. Both derive from their
`package.json` version unless `APP_VERSION` is set, which overrides both.

In practice it is always set, because the package.json versions are not bumped per release and
so distinguish nothing on their own. Two places stamp the commit:

- **CI** resolves `git rev-parse --short=12 HEAD` once per job and passes it as a `build-args`
  to every image it builds, in both the `e2e` and `build` jobs.
- **`npm run stack:up`** does the same for a real deployment, which is where it actually
  matters: CI builds with `load: true` and pushes nothing, so a CI-only stamp never reaches a
  running stack, and compose cannot shell out for a sha on its own.

The backend image **bakes** `APP_VERSION` as an `ENV`, since it reads the value at runtime.
That is why `docker-compose.yml` passes the variable through (`APP_VERSION:`, no value) rather
than as `${APP_VERSION:-}` — the latter sets an empty string whenever nobody exported one,
which would silently override the baked value and send the backend back to its package.json
version. `backend/src/common/app-version-build.spec.ts` asserts all of this, because every part
of it fails silently: the fallback always produces *a* string, so a dropped stamp breaks
nothing and is invisible until someone reads the column.

Each row is a self-contained snapshot with no foreign key, because the household merge
(ADR-0029) and the connection unlink (ADR-0032) make pure references uninterpretable exactly
when a two-school household is involved. See ADR-0044.

**Rate limit: 10 reports per hour per user** — counted as rows in `feedback`, not by the
global `ThrottlerGuard`, which keys on IP and would lock out a whole school NAT or both
parents of one household. The same reasoning `POST /school-links` follows. Over the limit the
route answers `429 RATE_LIMIT_EXCEEDED`; the route's `@Throttle` decorator is a crude per-IP
backstop on top. No new error codes: validation failures are the envelope's usual
`400 VALIDATION_ERROR`.

### GET /api/v1/admin/feedback

Operator-only triage over the same table. **Not** behind the parent session: an operator has
no `mashov_session` and no household, so the controller is `@Public()` to stand
`AppSessionGuard` down and `CloudflareAccessGuard` is its real gate. `Auth: Operator` in the
table above means a valid Cloudflare Access JWT in `Cf-Access-Jwt-Assertion`, verified
in-process (`jose`, `RS256` pinned, audience `ACCESS_AUD`, issuer `ACCESS_TEAM_DOMAIN`).

**Every refusal is 403, never 401.** `frontend/src/api/client.ts` turns a 401 into a hard
redirect to the parent sign-in page, so a 401 here would bounce the operator into a Mashov
login they have no account for. Missing, malformed, expired, wrong-audience and
unreachable-JWKS all collapse to the same `403 FORBIDDEN`, and the underlying reason is never
surfaced.

`filter` is one of three lenses, and an unrecognised value is a `400` rather than a silent
fall back to `all`:

| Filter | Predicate | Means |
|---|---|---|
| `all` | — | every report, newest first |
| `new` | `readAt IS NULL` | nobody has opened it yet |
| `awaiting` | `contactEmail IS NOT NULL AND respondedAt IS NULL` | answerable, and no answer recorded |

`awaiting` requires a reply address on purpose: a report with no `contactEmail` can never be
answered and must not sit in that lens forever.

Pagination is the standard offset envelope, counted **over the filtered set** so the totals
describe the page rather than the table. `totalPages` is `0` for an empty view, not `1`.

**`AdminFeedbackListItem`** omits `content` — the detail carries it, and a page of fifty rows
should not ship fifty 2000-character bodies. It carries `hasContactEmail` rather than the
address itself, which is what makes the `awaiting` lens legible without putting a parent's
email on screen fifty times:

```
{ id, subject, subjectOther, displayName, username, hasContactEmail,
  schools: string[],          // pre-rendered "label (semel)" from the row's own snapshot
  createdAt, notifiedAt, readAt, respondedAt }
```

**`AdminFeedbackDetail`** adds the whole row, delivery state included — `notifyAttempts` and
`notifyError` (bot token already redacted by the sender), so a report the outbox gave up on
is visible on the screen that replaced the notification:

```
{ ...AdminFeedbackListItem, contactEmail, content, pagePath, userAgent,
  viewportWidth, viewportHeight, appVersion, mashovUserId,
  notifyAttempts, notifyError }
```

All timestamps are ISO-8601 UTC; nulls are included explicitly rather than omitted; ids are
strings.

### GET /api/v1/admin/feedback/:id

**This GET has a side effect**: the first open stamps `readAt`, which is what makes a report
leave the `new` lens. Written once and never rewritten, so it stays the answer to *when a
human first saw this*. The alternative — a `PATCH` the client must remember to fire — makes
the `new` filter's correctness depend on the UI, and a report that stays "new" because a
render path changed is exactly the failure this feature exists to prevent.

`404 NOT_FOUND` for an id that does not exist.

### POST /api/v1/admin/feedback/:id/response

Records that this parent has been answered. `POST …/response`, not `…/mark-responded`:
`.claude/rules/api.md` allows no verb in a path. `200` rather than `201` — it creates no
addressable resource, it records a state transition and hands back the row it changed.

Idempotent, keeping the **original** timestamp: the field answers "when was this parent
answered", and a second click must not rewrite that to today. It also stamps `readAt` when
that is somehow still null, so a row can never be both answered and unread.

### School identity on the data

Every cross-child response carries the school each item belongs to, so the UI can label and
filter it. `schoolId` is the owning connection; `schoolShortLabel` is resolved **server-side as
a set**, so two schools in one cluster can never present the same chip (deriving it in the
client would put that collision rule in two languages).

| Response | Added fields |
|---|---|
| `GET /children` → `ChildListItem` | `schoolId`, `schoolName`, `schoolShortLabel`, `semel` |
| `GET /dashboard` → `children[]` | `schoolId`, `schoolShortLabel` |
| `GET /dashboard` → `feed[]`, `GET /feed` → `data[]` | `schoolId`, `schoolShortLabel` |
| `GET /mail/conversations` → `data[]` | `schoolId`, `schoolShortLabel` |

`schoolId` is always one of the **caller's own** connections, on every one of these responses:
a child two parents at one school share resolves to whichever connection belongs to the caller
asking, never to the other parent's, so the id is always resolvable against `me.schools`.

All four are `string \| null`. `null` is a real value and means **no badge**: an unstamped child,
whose ownership is not yet known, and mail, which is household-wide and genuinely has no child.
Clients must treat it as "unknown", never as a school named "null". Such an item stays
**visible** under every school filter — hiding it behind a chip it can never match would make it
unreachable — and for the inbox the **server** guarantees that, because `?schoolId=` is the
filter the chip sends.

`GET /mail/conversations` also accepts `?schoolId=` (a `HouseholdConnection.id`) to narrow to one
mailbox. It matches that connection's conversations **plus the unattributed ones**, and 404s a
connection belonging to another household.

Every school-aware UI surface renders nothing while `me.schools.length < 2`, so a one-school
household's markup is unchanged by all of the above.

### Connected schools

A household holds up to **4** school connections (see ADR-0029). `me.schools` is the cheap read
every page's school badge needs — `['me']` is already cached by the app shell — while
`/school-links` carries the management-only fields. One service method feeds both, so they
cannot disagree about which schools a household has.

**Removed in T14**, and recorded here because a client written against an older copy of this
table will have read them:

- `me.connectedSchool` was `schools[0]` under a singular name, so it could not describe a
  household with two schools. Use `me.schools`; `isPrimary` on `/school-links` is the only
  remaining "most recently used" hint, and it is a display hint.
- `DashboardResponse.school` was the household's most recently used connection, with the same
  problem. Every school label on that response is per-item now (`schoolId`,
  `schoolShortLabel`), resolved per child.
- `PUT`/`DELETE /api/v1/connection` were aliases over the same service methods as
  `/school-links`; `PUT` meant "the most recently used school" and `DELETE` meant "every
  school", the only things they could mean since both predate a household having more than
  one. Use `PUT /api/v1/school-links/:id` and `DELETE /api/v1/school-links` — note the latter
  answers **204 with no body** where the alias answered `200 { ok: true }`. Both paths now
  404.

| Method | Path | Auth | Request | Response | Codes |
|---|---|---|---|---|---|
| GET | `/api/v1/school-links` | Yes | — | `{ data: SchoolLink[], pagination }` | 200, 401 |
| POST | `/api/v1/school-links` | Yes | `{ semel, username, password }` | `SchoolLink` | 201, 400, 401, 409, 422, 429, 502 |
| PUT | `/api/v1/school-links/:id` | Yes | `{ username?, password? }` | `SchoolLink` | 200, 400, 401, 404, 409, 502 |
| DELETE | `/api/v1/school-links/:id` | Yes | — | — | 204, 401, 404 |
| DELETE | `/api/v1/school-links` | Yes | — | — | 204, 401 |

```ts
interface MeSchool {
  id: string; semel: number; schoolName: string;
  shortLabel: string;   // resolved server-side as a SET, so two schools never share one
  schoolYear: number;
}

interface SchoolLink extends MeSchool {
  username: string;     // never the password, in any form
  childrenCount: number;
  isPrimary: boolean;   // the most recently used school; a display hint, never a scope
  lastLoginAt: string | null;
  lastSyncAt: string | null;   // null => the first sync has not SUCCEEDED yet
  active: boolean;
}
```

`POST /api/v1/school-links` is rate-limited to **5 attempts per 15 minutes per user** — not per
IP: it brute-forces upstream Mashov credentials from inside an authenticated session, which
sign-in's IP limit does not cover. It does **not** wait for a sync; the children arrive in the
login response and the rest is fired in the background.

Its failures, each with the message the UI shows:

| Code | HTTP | Meaning |
|---|---|---|
| `INVALID_CREDENTIALS` | 401 | Mashov rejected the school's username or password. **Not** an expired session — `apiFetch` skips its sign-in redirect for this code specifically. |
| `UPSTREAM_ERROR` | 502 | Mashov unreachable. Never reported as bad credentials. |
| `SCHOOL_ALREADY_LINKED` | 409 | A second account at an already-linked school. Refused: it would duplicate every child. |
| `CONNECTION_ALREADY_LINKED` | 409 | This exact account is already linked, here or to another household. |
| `NO_CHILDREN_FOUND` | 422 | No children in the account — usually a student's credentials rather than a parent's. **Nothing is persisted.** |
| `NO_ACTIVE_CHILDREN` | 422 | Every child in the account is inactive. **Nothing is persisted.** |
| `LIMIT_REACHED` | 409 | Already at 4 active connections. |
| `RATE_LIMITED` | 429 | More than 5 attempts in 15 minutes. |

A `404` — never a `403` — is returned for a `:id` belonging to another household, on every verb.
A `403` would confirm the id names a real connection.
| GET | `/api/v1/sync/status` | Yes | — | `{ done: boolean, sourcesCompleted: number, sourcesTotal: number, phase: "idle" \| "running" \| "stale" \| "success" \| "partial" \| "failed" \| "unknown", refreshId: string \| null, startedAt: string \| null, endedAt: string \| null, tasksTotal: number, tasksSettled: number, tasksFailed: number, currentTask: string \| null, tasks: Array<{ task: string, status: "running" \| "success" \| "failed" }> }` | 200, 401 | implemented |

| GET | `/api/v1/sync/data-version` | Yes | — | `{ sources: Record<string, string>, version: string, refreshing: boolean, connectionCount: number }` | 200, 401, 404 | implemented |

Both `GET /api/v1/sync/status` and `POST /api/v1/sync/refresh` accept an optional
`?schoolId=<connectionId>`, and `404` on one belonging to another household. Omitted, they
cover **every** active connection: refresh runs them sequentially (concurrency 1 — two
simultaneous Mashov logins from one household invites a rate limit), and status aggregates one
envelope per connection.

The aggregation is worst-wins, so `done` means **every** school has stopped rather than
whichever one finished first — releasing the first-login screen early would land the parent on a
Home page missing half their children. `tasksTotal`, `tasksSettled` and `tasksFailed` are summed,
and a `schools: SyncStatusSchool[]` breakdown lets the UI name the school it is waiting on:

```ts
interface SyncStatusSchool {
  schoolId: string; semel: number; schoolName: string | null;
  phase: SyncStatusPhase;
  tasksTotal: number; tasksSettled: number; tasksFailed: number;
  currentTask: string | null;
}
```

### `GET /api/v1/sync/data-version` — "has anything changed?"

One short digest of the newest **successful** sync per base source, so the client can revalidate
its cache without refetching anything. The client holds the answer against its previous one and
invalidates only the query families whose source moved; an unchanged `version` costs zero content
requests. See [ADR-0048](adr/0048-staleness-is-revalidated-against-a-server-data-version.md).

| Field | Meaning |
|---|---|
| `sources` | ISO-8601 UTC per **base** source name. A source with no successful run is absent. |
| `version` | `v1-<16 hex>`: a sorted, order-independent sha256 over `source=<epochMs>` pairs. |
| `refreshing` | A **keep-polling hint**, true while any in-scope envelope is `running` and fresh. `GET /sync/status` remains the authority on phase and progress. |
| `connectionCount` | How many connections the map covers. `0` means no linked school, which is not an error. |

- **Granularity is base source, not per student, for privacy rather than payload.** The read
  admits cron-written runs (`householdConnectionId IS NULL`) — the branch-wide NULL rule — so a
  per-student map would carry other households' `homework:<guid>` keys. Containing that the way
  `SettingsService.studentGuidsIn` does costs a query per request and defeats the point. Base
  source reports no guids at all, and the client loses nothing: invalidating `['child-grades']`
  refetches only the mounted child's query. (The residual this contains is recorded under
  `GET /api/v1/settings/source-health` above.)
- **Never a 500.** A failed database read answers `200` with `sources: {}` and the sentinel
  `version: "v1-unavailable"` — a sentinel rather than the empty map's own digest, so a hiccup
  does not read as "everything was deleted" and trigger a client-wide invalidation storm.
- **`Cache-Control: no-store`.** Without it the proxy can serve a stale version and the probe
  reports "no change" forever.
- A 5-second Redis cache (`sync:dataversion:<userId>:<schoolId ?? all>`) collapses the burst of
  N tabs refocusing at once into one database round trip. Both the read and the write of it
  degrade to a live compute; Redis must never fail this endpoint.
- `?schoolId=<connectionId>` is accepted with the same 404-never-403 semantics as its two
  siblings. Omitted, it covers **every** active connection — the version has to move when any of
  a household's schools syncs. Throttled at 120/minute **per IP** (Nest's default tracker, like
  every other route here): a tab costs 0.2 requests a minute idle and 12 while that parent's own
  household is refreshing, so the budget covers ten concurrently refreshing tabs behind one
  address. The guard runs before the handler, so the 5-second cache bounds database reads, not
  throttle consumption.

### `POST /api/v1/sync/refresh` — the task set it runs

The manual refresh runs the **`login`** task set: every *fast-moving* source a page reads from
our own tables — the ones whose TTL is under a day (`students`, `homework`, `behavior`,
`mail_inbox`, `mail_counts`, `achvas`, `grades`, `message_board`). `SchoolLinksService` runs the
same set when a school is linked; those are the set's only two producers. `grades` and `message_board` were added with the staleness work — without them
רענן נתונים genuinely could not bring in a new mark or a new notice, and waited out
`SyncOnReadService`'s 6h/12h TTL instead.

`timetable`, `bells`, `groups`, `lessons_count` and `user_details` are page reads too, but stay
out by design: all five carry a 7-day TTL and the refresh runs with `respectTtl: false`, so including them would put a
weekly-cadence upstream fetch behind a button a parent can press five times a minute.
`SyncOnReadService` fetches them on first view. `releases` and `schoolActivities` stay out too —
the pages that show them read **live** from Mashov, not from the tables those tasks fill.

### `GET /api/v1/sync/status` — completion semantics

`done` is the refresh's own report, read from the per-connection refresh envelope in Redis
(`sync:refresh:<connectionId>`). It is **not** derived from `sync_run` rows, and this endpoint
does not read that table at all.

| Situation | `phase` | `done` |
|---|---|---|
| No active connection, or no envelope | `idle` | `false` |
| Envelope `running` and fresh | `running` | `false` |
| Envelope `running` but `updatedAt` older than 5 minutes | `stale` | `true` |
| Every task succeeded | `success` | `true` |
| At least one task failed | `partial` | `true` |
| The refresh threw outside a task | `failed` | `true` |
| Redis unreachable | `unknown` | `false` (never a 500) |

`partial` is `done` on purpose: a failed source is per-source health, reported by
`GET /api/v1/settings/source-health`, and never a reason to hold a user on the first-login
screen. `stale` is `done` for the same reason in reverse — a backend killed mid-refresh must
release every waiting client, not just one that happens to have its own timeout.

`sourcesCompleted` and `sourcesTotal` are preserved aliases of `tasksSettled` and `tasksTotal`
so clients written against the previous payload keep working. The previous implementation
compared a count of distinct successful `sync_run` sources inside a 30-minute window against a
hardcoded `TOTAL_SYNC_SOURCES = 16`; source keys are per-student and per-connection, so that
target was unreachable for any household with a failing source and already passed for any
household with two children.

`sourcesCompleted`/`sourcesTotal` now carry *task* counts under *source* names. The task count is
the wired task list (16 today) and does not vary with the number of children or connections —
that independence is the fix. The UI string ("N / M מקורות הושלמו") is unchanged for
compatibility.

### `GET /api/v1/settings/source-health` — scoping

Scoped to the caller's active household connection; a user with no connection gets an empty
`sources` array and no database read. Two deliberate details:

- **Runs with a NULL connection are included.** Every `@Cron` entrypoint calls its task's
  `execute()` with no context, so `openRun` stores `householdConnectionId = null` for all
  scheduled runs. Excluding those would report `never_synced` for a dozen sources whose crons
  succeed every twelve minutes — turning the one page that answers "is syncing working" into a
  page that always says no.
- **Per-student source keys come from the caller's own snapshot**, not from
  `student.findMany`. `FreshnessService.getAllSourceHealth` emits one `<source>:<guid>` entry per
  guid it is handed whether or not a run exists, so passing every active child listed every
  household's child identifiers regardless of how the `sync_run` reads were filtered.

**Known residual.** `Student` has no household column, so per-student tasks iterate every child
in the database and stamp those runs with whichever connection triggered the refresh (cron runs
with none). A caller whose refresh has run can therefore still see a guid that is not theirs.
Closing that needs `Student` scoped to a household — a schema change with its own ADR. What is
gone is the unconditional enumeration, which leaked every child to every user regardless of sync
activity.

**Also unscoped, and not fixed here:** `overallState` and `contentFreshness` in the same response
come from `computeContentFreshness()`, which reads *any* active connection and aggregates over
every student. One household parked on an old school year therefore degrades everyone's
`overallState`. That predates this change and needs its own fix.

### `GET /api/v1/settings/profile` — scoping

Requires a session (401 without one) and returns only the caller's own profile. It previously
used `parentProfile.findFirst()` and `householdConnection.findFirst({ active: true })`, neither
filtered by user, so any signed-in parent received *a* profile — some arbitrary household's
`displayName`, `email` and `cellphone`, plus their school.

`ParentProfile` has no `userId`. It is keyed on `upstreamUserId`, which is Mashov's
`credential.userId` — the same value stored as `AppUser.mashovUserId` at login — so the caller's
app-user row is the hop from a session to a profile. The household is filtered on `userId`
directly.

`displayName` falls back to `AppUser.displayName` when the profile row has none.
`user-details.task` never writes `ParentProfile.displayName`, so for most callers it is null;
unscoped, the page happened to show whichever profile came back first, and scoping it without the
fallback would have left the name blank. Returns `null` (an empty body) when the caller has no
profile row, rather than someone else's.

**The name is stripped of its trailing `[...]` group** (`common/parent-name.ts`), on this route
and on `/auth/me`. `credential.displayName` is per-school and arrives as the parent's name plus
ONE of that school's children — `"קורס דמיטרי [מיקה ז8]"` — and the single global
`AppUser.displayName` holds whichever credential created the user, so every card named that one
child under every school. The stored value stays raw; the children come from `StudentConnection`
instead, as `children` per entry here and as `childrenCount` on `/auth/me`. Both reads use the
predicates their neighbours use — `listLinks`' count query here, `visibleStudentWhere` there —
so a card cannot disagree with the school row beneath it, nor the header with `/children`.

### Phase 1 Endpoints (all require Auth: Yes in Phase 2)

| Method | Path | Auth? | Request Body / Query Params | Response Body | Status Codes | Status |
|--------|------|-------|----------------------------|---------------|-------------|--------|
| GET | `/health` | No | — | `{ status: "ok" \| "degraded", db: "connected" \| "error" }` | 200 | implemented |
| GET | `/api/v1/dashboard` | **Yes** (Phase 2) | — | See [Dashboard Response](#get-apiv1dashboard) | 200, 401 | changed |
| GET | `/api/v1/feed` | **Yes** (Phase 2) | `?page=1&limit=20` | See [Feed Response](#get-apiv1feed) | 200, 401 | changed |
| GET | `/api/v1/children` | **Yes** (Phase 2) | — | See [Children List Response](#get-apiv1children) | 200, 401 | changed |
| GET | `/api/v1/children/:studentGuid` | **Yes** (Phase 2) | — | See [Child Workspace Response](#get-apiv1childrenstudentguid) | 200, 401, 404 | changed |
| GET | `/api/v1/children/:studentGuid/homework` | **Yes** (Phase 2) | `?page=1&limit=50&status=all\|new\|archived` (`all` excludes archived) | See [Homework Response](#get-apiv1childrenstudentguidhomework) | 200, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/homework/:homeworkId/is-new` | **Yes** (Phase 2) | `{ isNew: boolean }` | See [Homework Item](#homework-item-shape) | 200, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/homework/:homeworkId/archive` | **Yes** (Phase 2) | `{ isArchived: boolean }` | See [Homework Item](#homework-item-shape) | 200, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/homework/is-new` | **Yes** (Phase 2) | `{ homeworkIds: string[], isNew: boolean }` | `{ updated: number }` | 200, 400, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/homework/archive` | **Yes** (Phase 2) | `{ homeworkIds: string[], isArchived: boolean }` | `{ updated: number }` | 200, 400, 401, 404 | changed |
| GET | `/api/v1/children/:studentGuid/behavior` | **Yes** (Phase 2) | `?page=1&limit=50&bucket=all\|attention\|positive\|neutral&status=all\|new\|archived` (`all` excludes archived) | See [Behavior Response](#get-apiv1childrenstudentguidbehavior) | 200, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/behavior/:behaviorId/is-new` | **Yes** (Phase 2) | `{ isNew: boolean }` | See [Behavior Item](#behavior-item-shape) | 200, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/behavior/:behaviorId/archive` | **Yes** (Phase 2) | `{ isArchived: boolean }` | See [Behavior Item](#behavior-item-shape) | 200, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/behavior/is-new` | **Yes** (Phase 2) | `{ behaviorIds: string[], isNew: boolean }` | `{ updated: number }` | 200, 400, 401, 404 | changed |
| PUT | `/api/v1/children/:studentGuid/behavior/archive` | **Yes** (Phase 2) | `{ behaviorIds: string[], isArchived: boolean }` | `{ updated: number }` | 200, 400, 401, 404 | changed |
| GET | `/api/v1/children/:studentGuid/subjects` | **Yes** (Phase 2) | — | See [Subjects Response](#get-apiv1childrenstudentguidsubjects) | 200, 401, 404 | changed |
| GET | `/api/v1/children/:studentGuid/grades` | **Yes** (Phase 2) | — | See [Grades Response](#get-apiv1childrenstudentguidgrades) | 200, 401, 404 | new |
| GET | `/api/v1/children/:studentGuid/notices` | **Yes** (Phase 2) | — | See [Notices Response](#get-apiv1childrenstudentguidnotices) | 200, 401, 404 | changed |
| GET | `/api/v1/children/:studentGuid/timetable` | **Yes** (Phase 2) | — | See [Timetable Response](#get-apiv1childrenstudentguidtimetable) | 200, 401, 404 | changed |
| GET | `/api/v1/mail/summary` | **Yes** (Phase 2) | — | See [Mail Summary Response](#get-apiv1mailsummary) | 200, 401 | changed |
| GET | `/api/v1/mail/conversations` | **Yes** (Phase 2) | `?page=1&limit=20&filter=all\|new\|archived` | See [Conversations List Response](#get-apiv1mailconversations) | 200, 401 | changed |
| GET | `/api/v1/mail/conversations/:id` | **Yes** (Phase 2) | — | See [Conversation Detail Response](#get-apiv1mailconversationsid) | 200, 401, 404 | changed |
| PUT | `/api/v1/mail/conversations/mark-read` | **Yes** (Phase 2) | `{ conversationIds: string[] }` | `{ updated: number }` | 200, 400, 401 | changed |
| PUT | `/api/v1/mail/conversations/mark-unread` | **Yes** (Phase 2) | `{ conversationIds: string[] }` | `{ updated: number }` | 200, 400, 401 | changed |
| PUT | `/api/v1/mail/conversations/archive` | **Yes** (Phase 2) | `{ conversationIds: string[] }` | `{ updated: number }` | 200, 400, 401 | changed |
| PUT | `/api/v1/mail/conversations/unarchive` | **Yes** (Phase 2) | `{ conversationIds: string[] }` | `{ updated: number }` | 200, 400, 401 | changed |
| GET | `/api/v1/settings/source-health` | **Yes** (Phase 2) | — | See [Source Health Response](#get-apiv1settingssource-health) | 200, 401 | changed |
| GET | `/api/v1/settings/profile` | **Yes** (Phase 2) | — | See [Profile Response](#get-apiv1settingsprofile) | 200, 401 | changed |
| POST | `/api/v1/sync/refresh` | **Yes** (Phase 2) | — | `{ started: true, message: string }` | 202, 401 | changed |

### Digest — per-child daily activity briefing

Delivery is strictly opt-in: a child receives a digest only if an enabled recipient row exists
for it. See ADR-0026 (delivery and LLM egress), ADR-0027 (derived deadlines) and ADR-0035
(per-user isolation).

A run is one **(child, subscribing parent)**, not one child: both parents of a shared child get
their own message, their own dedup ledger and their own delivery row, and each message carries
only that parent's unanswered consent forms.

| Method | Path | Auth | Request Body | Response Body | Status | State |
|--------|------|------|--------------|---------------|--------|-------|
| GET | `/api/v1/digest/recipients?studentGuid=&page=&limit=` | **Yes** | — | Paginated `DigestRecipient[]` | 200, 400, 401 | changed |
| POST | `/api/v1/digest/recipients` | **Yes** | `{ studentGuid, channel, address, displayName? }` | `{ data: DigestRecipient }` | 201, 400, 401, 403 | new |
| PATCH | `/api/v1/digest/recipients/:id` | **Yes** | `{ enabled?, displayName? }` | `{ data: DigestRecipient }` | 200, 401, 404 | new |
| DELETE | `/api/v1/digest/recipients/:id` | **Yes** | — | — | 204, 401, 403, 404 | new |
| POST | `/api/v1/digest/runs` | **Yes** | `{ studentGuid?, dryRun? }` | `{ data: DigestRunResult[] }` | 201, 401, 429 | new |
| GET | `/api/v1/digest/deliveries?studentGuid=&page=&limit=` | **Yes** | — | Paginated `DigestDelivery[]` | 200, 401 | changed |
| POST | `/api/v1/digest/telegram-links` | **Yes** | `{ studentGuids: string[] }` | `{ data: TelegramLink }` | 201, 400, 401, 403, 429, 503 | new |
| GET | `/api/v1/digest/telegram-links/:code` | **Yes** | — | `{ data: TelegramLinkState }` | 200, 401, 404 | new |
| DELETE | `/api/v1/digest/telegram-links` | **Yes** | — | — | 204, 401 | new |

`studentGuid` on `GET /digest/recipients` is **optional**. Omitted, it answers every recipient
row the caller owns, which is what the `/more` Telegram card asks for: "what am I subscribed
to". Child names, classes and school labels are joined client-side from the already-cached
children list, so there is no new read route and no server-side join.

The route is paginated like `GET /digest/deliveries` (default `page=1`, `limit=20`, max `limit=100`),
because `.claude/rules/api.md` allows no unbounded list route. The `/more` card is not a paged
list -- its question is "everything" -- so it sends `limit=100` explicitly rather than relying on
a household never outgrowing the default page.

---

## Response Body Schemas

### GET /api/v1/dashboard

```typescript
{
  freshness: {
    state: "fresh" | "syncing" | "stale" | "degraded";
    lastSyncAt: string | null;           // ISO 8601, most recent successful sync across all sources
    staleSources: string[];              // source names that are past their stale threshold
  };
  summary: {
    unreadConversations: number;         // from mail_conversation.isUnread count
    recentHomeworkCount: number;         // household-wide homework_item in last 7 days
    recentBehaviorCount: number;         // household-wide non-positive behavior_item in last 7 days
    childrenCount: number;               // active student count
  };
  feed: Array<{                          // max 20 items; full feed via GET /api/v1/feed
    id: string;
    sourceType: "homework" | "behavior" | "mail" | "positive";
    sourceId: string;
    studentGuid: string | null;
    studentName: string | null;
    title: string;
    summary: string;
    category: string;
    priority: "high" | "medium" | "low";
    isPositive: boolean;
    isUnread: boolean;
    isHandled: boolean;
    eventAt: string;                     // ISO 8601
    syncedAt: string;                    // ISO 8601
    linkPath: string;
  }>;
  children: Array<{
    studentGuid: string;
    privateName: string;
    familyName: string;
    fullName: string;
    classCode: string;
    classNum: number;
    recentHomeworkCount: number;         // unread homework this school year
    recentBehaviorCount: number;         // unread "attention" behaviour this school year
    positiveBehaviorCount: number;       // unread "positive" behaviour this school year
    neutralBehaviorCount: number;        // unread "neutral" (attendance) this school year
    latestUpdateAt: string | null;       // ISO 8601
    oneLineStatus: string;               // e.g. "3 homework items, 1 behavior event"
  }>;
  school: {
    schoolName: string;
    schoolYear: number;
  };
}
```

### GET /api/v1/feed

```typescript
{
  data: Array<{
    id: string;
    sourceType: "homework" | "behavior" | "mail" | "positive";
    sourceId: string;
    studentGuid: string | null;
    studentName: string | null;
    title: string;
    summary: string;
    category: string;
    priority: "high" | "medium" | "low";
    isPositive: boolean;
    isUnread: boolean;
    isHandled: boolean;
    eventAt: string;                     // ISO 8601
    syncedAt: string;                    // ISO 8601
    linkPath: string;
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
```

### GET /api/v1/children

```typescript
{
  data: Array<{
    studentGuid: string;
    privateName: string;
    familyName: string;
    fullName: string;
    classCode: string;                   // Hebrew letter, e.g. "ג"
    classNum: number;
    gender: string;                      // "נ" | "ז"
    isActive: boolean;
    recentHomeworkCount: number;         // unread homework this school year
    recentBehaviorCount: number;         // unread "attention" behaviour this school year
    positiveBehaviorCount: number;       // unread "positive" behaviour this school year
    neutralBehaviorCount: number;        // unread "neutral" (attendance) this school year
    subjectCount: number;
    latestUpdateAt: string | null;       // ISO 8601
  }>;
}
```

### GET /api/v1/children/:studentGuid

```typescript
{
  student: {
    studentGuid: string;
    privateName: string;
    familyName: string;
    fullName: string;
    classCode: string;
    classNum: number;
    gender: string;
    isActive: boolean;
  };
  summary: {
    recentHomeworkCount: number;         // unread homework this school year
    recentBehaviorCount: number;         // unread "attention" behaviour this school year
    positiveBehaviorCount: number;       // unread "positive" behaviour this school year
    neutralBehaviorCount: number;        // unread "neutral" (attendance) this school year
    subjectCount: number;
    totalWeeklyHours: number;            // sum of subject_enrollment.weeklyHours
  };
  lastSyncAt: string | null;            // ISO 8601, latest sync_run.endedAt for this child's sources
}
```

### GET /api/v1/children/:studentGuid/homework

Query param semantics for `status`:
- `new` → `isNew=true` and `isArchived=false`
- `all` → all non-archived items (`isArchived=false`), regardless of `isNew`
- `archived` → archived items only (`isArchived=true`)

Year scope is per tab: `new` and `all` return the **current school year** only; `archived` spans the full `MASHOV_YEAR` window (earliest year fetched through the current year). A past-year item (`schoolYear` below the student's current year; `schoolYear = 0` is "unknown" and never counts as past) is **derived archived**: it is returned with `isArchived: true`, `isNew: false`, `isPastYear: true` regardless of the stored per-user state, and appears only under `status=archived`. The derived flag outranks the stored one: `PUT .../archive` with `isArchived: false` and `PUT .../is-new` both still succeed and still write the per-user row, but the response and every later read re-derive the flags, so the item stays `isArchived: true, isNew: false`. The UI therefore offers no restore or read toggle on such an item — it renders a `שנה קודמת` badge instead. See ADR-0036.

```typescript
{
  data: Array<{
    id: string;
    studentGuid: string;
    lessonId: number;
    groupId: number;
    lessonDate: string;                  // ISO 8601 date, e.g. "2026-03-05T00:00:00Z"
    lesson: number;                      // period number
    subjectName: string;                 // Hebrew
    homeworkText: string;                // Hebrew
    remark: string | null;               // lesson topic / teacher remark
    files: Array<{
      fileId: string;
      fileName: string;
    }>;
    isNew: boolean;                      // true until explicitly dismissed
    isArchived: boolean;                 // soft-archived by the parent, or derived from isPastYear
    isPastYear: boolean;                 // item's school year is before the student's current year
    updatedAt: string;                   // ISO 8601
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
```

#### Homework Item Shape

Used in both list and mutation responses:

```typescript
{
  id: string;
  studentGuid: string;
  lessonId: number;
  groupId: number;
  lessonDate: string;
  lesson: number;
  subjectName: string;
  homeworkText: string;
  remark: string | null;
  files: Array<{ fileId: string; fileName: string; }>;
  isNew: boolean;
  isArchived: boolean;                   // stored flag OR isPastYear
  isPastYear: boolean;                   // true => archived by derivation; not restorable
  updatedAt: string;
}
```

### PUT /api/v1/children/:studentGuid/homework/is-new

```typescript
// Request
{
  homeworkIds: string[];
  isNew: boolean;
}

// Response
{
  updated: number;
}
```

### PUT /api/v1/children/:studentGuid/homework/archive

```typescript
// Request
{
  homeworkIds: string[];
  isArchived: boolean;
}

// Response
{
  updated: number;
}
```

### GET /api/v1/children/:studentGuid/behavior

Query param semantics for `status`:
- `new` → `isNew=true` and `isArchived=false`
- `all` → all non-archived items (`isArchived=false`), regardless of `isNew`
- `archived` → archived items only (`isArchived=true`)

Year scope is per tab: `new` and `all` return the **current school year** only; `archived` spans the full `MASHOV_YEAR` window (earliest year fetched through the current year). A past-year item (`schoolYear` below the student's current year; `schoolYear = 0` is "unknown" and never counts as past) is **derived archived**: it is returned with `isArchived: true`, `isNew: false`, `isPastYear: true` regardless of the stored per-user state, and appears only under `status=archived`. The derived flag outranks the stored one: `PUT .../archive` with `isArchived: false` and `PUT .../is-new` both still succeed and still write the per-user row, but the response and every later read re-derive the flags, so the item stays `isArchived: true, isNew: false`. The UI therefore offers no restore or read toggle on such an item — it renders a `שנה קודמת` badge instead. See ADR-0036.

```typescript
{
  data: Array<{
    id: string;
    studentGuid: string;
    lessonId: number;
    groupId: number;
    eventCode: number;
    achvaCode: number;
    achvaName: string;                   // Hebrew label
    bucket: "attention" | "positive" | "neutral";
    priority: "high" | "medium" | "low";
    justifiable: boolean;
    lessonDate: string;                  // ISO 8601
    lesson: number | null;               // period number
    subject: string;                     // Hebrew
    reporter: string;                    // teacher name
    remark: string | null;               // null if "ללא הערות" or empty
    justification: string | null;        // null if "ללא הערות" or empty
    eventAt: string;                     // ISO 8601
    isNew: boolean;                      // true until explicitly dismissed
    isArchived: boolean;                 // soft-archived by the parent, or derived from isPastYear
    isPastYear: boolean;                 // item's school year is before the student's current year
    updatedAt: string;                   // ISO 8601
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
```

#### Behavior Item Shape

Used in both list and mutation responses:

```typescript
{
  id: string;
  studentGuid: string;
  lessonId: number;
  groupId: number;
  eventCode: number;
  achvaCode: number;
  achvaName: string;
  bucket: "attention" | "positive" | "neutral";
  priority: "high" | "medium" | "low";
  justifiable: boolean;
  lessonDate: string;
  lesson: number | null;
  subject: string;
  reporter: string;
  remark: string | null;
  justification: string | null;
  eventAt: string;
  isNew: boolean;
  isArchived: boolean;                   // stored flag OR isPastYear
  isPastYear: boolean;                   // true => archived by derivation; not restorable
  updatedAt: string;
}
```

### PUT /api/v1/children/:studentGuid/behavior/is-new

```typescript
// Request
{
  behaviorIds: string[];
  isNew: boolean;
}

// Response
{
  updated: number;
}
```

### PUT /api/v1/children/:studentGuid/behavior/archive

```typescript
// Request
{
  behaviorIds: string[];
  isArchived: boolean;
}

// Response
{
  updated: number;
}
```

### GET /api/v1/children/:studentGuid/subjects

```typescript
{
  data: Array<{
    id: string;
    studentGuid: string;
    groupId: number;
    groupName: string;                   // e.g. "מתמטיקה ג3"
    subjectName: string;                 // Hebrew
    teachers: Array<{
      teacherGuid: string;
      teacherName: string;
    }>;
    inactiveTeachers: Array<{
      teacherGuid: string;
      teacherName: string;
    }>;
    weeklyHours: number;
    lessonsCount: number;                // lessons held so far
    updatedAt: string;                   // ISO 8601
  }>;
}
```

### GET /api/v1/children/:studentGuid/grades

Every graded assessment of the current school year, newest `eventDate` first. Read from
our own Postgres (`grade_item`), freshened on view behind a 6h TTL — not an upstream passthrough, so
it answers through a Mashov outage. Full list, no pagination: one child's year is tens of
rows.

The response is **flat and ungrouped on purpose**. Grouping by subject and the per-subject
average are computed client-side in `frontend/src/components/child/grades-model.ts`, where
the arithmetic is unit-tested on its own. The average is a plain mean: upstream's `rate`
and `gradeRate` are `0.0` on every observed row, so there is nothing to weight.

Empty array when nothing has synced yet, which is also what a school with
`denyStudentsRegularGrades` or a class on textual grades produces.

```typescript
{
  data: Array<{
    id: string;
    studentGuid: string;
    gradingEventId: number;              // upstream grading event; unique within a year
    grade: number;                       // 0-100
    gradingPeriod: number;               // term within the school year
    gradeTypeId: number;                 // 1=מבחן 2=בוחן 3,4=הערכה חלופית 7=מטלה עם ציון
    gradeType: string;                   // Hebrew label matching gradeTypeId
    gradingEvent: string;                // free-text assessment title, Hebrew
    groupId: number;
    groupName: string;                   // e.g. "מתמטיקה ז8"
    subjectName: string;                 // Hebrew
    teacherName: string;                 // Hebrew
    eventDate: string;                   // ISO 8601 — when the assessment was sat
    enteredAt: string;                   // ISO 8601 — when the teacher keyed the grade in
    updatedAt: string;                   // ISO 8601
  }>;
}
```

### GET /api/v1/children/:studentGuid/notices

```typescript
{
  data: Array<{
    id: string;
    studentGuid: string;
    eventId: number;
    eventText: string;                   // sanitized HTML (DOMPurify applied before storage)
    expirationDate: string;              // ISO 8601 — only non-expired items returned
    inSite: boolean;
    updatedAt: string;                   // ISO 8601
  }>;
}
```

### GET /api/v1/children/:studentGuid/timetable

Returns the student's weekly timetable. Synced weekly (Sunday 03:00). Returns an empty array when no data has been synced yet.

`schedule` is the school day's clock: when each period runs, and the breaks between
them. Periods come from the school's own bell schedule when Mashov served one and from
a bundled default otherwise — `source` says which, and a client rendering `'default'`
times must caption them as approximate. Breaks are **derived** from the gaps between
periods, never fetched; they span the full schedule, so a client renders only the ones
between rows it is actually showing. See [ADR-0037](adr/0037-bell-schedule-source-and-derived-breaks.md).

```typescript
{
  schedule: {
    source: 'school' | 'default';
    periods: Array<{
      lesson: number;                    // matches `data[].lesson`
      startTime: string;                 // "HH:MM", school-local wall clock
      endTime: string;                   // "HH:MM"
    }>;
    breaks: Array<{
      afterLesson: number;               // the period the break follows
      startTime: string;                 // "HH:MM" — that period's endTime
      endTime: string;                   // "HH:MM" — the next period's startTime
      minutes: number;                   // 5..90; outside that range no break is emitted
      kind: 'recess' | 'lunch';          // at most one 'lunch' per schedule
    }>;
  };
  data: Array<{
    id: string;
    studentGuid: string;
    groupId: number;
    day: number;                         // 1=Sunday … 6=Friday (Israeli school week)
    lesson: number;                      // period number within the day
    roomNum: string;                     // empty string if not set
    weeks: number;                       // -1 = all weeks; positive = specific week mask
    groupName: string;                   // e.g. "מתמטיקה ג3"
    subjectName: string;                 // Hebrew subject name
    teachers: Array<{
      teacherGuid: string;
      teacherName: string;
    }>;
    updatedAt: string;                   // ISO 8601
  }>;
}
```

### GET /api/v1/mail/summary

```typescript
{
  newCount: number;                      // authoritative from mail_conversation.isNew count
  recentConversations: Array<{           // top 3 most recent new/unread, for home screen preview
    conversationId: string;
    subject: string;
    senderNamePreview: string;
    sendTime: string;                    // ISO 8601
    isNew: boolean;
    hasAttachments: boolean;
    preventReply: boolean;
  }>;
  lastSyncAt: string | null;            // ISO 8601
}
```

### GET /api/v1/mail/conversations

Query params: `page=1`, `limit=20`, `filter=all|new|archived`

```typescript
{
  data: Array<{
    conversationId: string;
    subject: string;
    senderNamePreview: string;           // from messages[0].senderName
    sendTime: string;                    // ISO 8601
    isNew: boolean;                      // matches upstream isNew / unread state
    hasDrafts: boolean;
    hasAttachments: boolean;
    preventReply: boolean;
    labels: string[];
    lastFetchedAt: string;               // ISO 8601
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
```

### GET /api/v1/mail/conversations/:id

Note: If `bodyHtmlSanitized` is null in DB (not yet fetched), backend lazily fetches from upstream, sanitizes, stores, and returns.

```typescript
{
  conversationId: string;
  subject: string;
  sendTime: string;                      // ISO 8601
  isNew: boolean;                        // matches upstream isNew / unread state
  hasDrafts: boolean;
  hasAttachments: boolean;
  preventReply: boolean;
  labels: string[];
  messages: Array<{
    messageId: string;
    conversationId: string;
    senderId: string;
    senderName: string;                  // e.g. "מורים/מעיינה סגל"
    subject: string;
    bodyHtmlSanitized: string;           // DOMPurify-sanitized HTML
    bodyTextPreview: string;             // first 200 chars of stripped HTML
    sendTime: string;                    // ISO 8601
    isNew: boolean;
    recipients: Array<{
      displayOrder: number;
      displayName: string;               // Hebrew label, e.g. "שכבה/ו/כל הורי השכבה"
      valueType: string;                 // "ClassCode" | ...
      targetType: string;                // "Educators" | "Contacts" | ...
      isGroup: boolean;
    }>;
    preventReply: boolean;
    sentViaEmail: boolean;
    sentViaSms: boolean;
  }>;
  lastFetchedAt: string;                 // ISO 8601
}
```

### GET /api/v1/settings/source-health

```typescript
{
  sources: Array<{
    source: string;                      // e.g. "notifications", "homework:studentGuid", "mail_inbox"
    status: "fresh" | "stale" | "failed" | "never_synced";
    lastSuccessAt: string | null;        // ISO 8601
    lastAttemptAt: string | null;        // ISO 8601
    lastErrorMessage: string | null;
    fetchedCount: number | null;
    staleThresholdMinutes: number;
  }>;
  overallState: "fresh" | "syncing" | "stale" | "degraded";
  lastFullSyncAt: string | null;         // ISO 8601
}
```

### GET /api/v1/settings/profile

Scoped to the caller — see [the scoping note](#get-apiv1settingsprofile--scoping). `null` (an
empty body) when the caller has no profile row.

```typescript
{
  householdConnectionId: string;         // which linked school these details are from
  upstreamUserId: string;                // Mashov credential.userId
  displayName: string;                   // profile name, else the app user's; `[...]` stripped
  email: string;
  cellphone: string;
  schoolName: string;
  schoolYear: number;
  schoolCode: number;
  detailsState: number;
  // The children THIS school lists; `[]` while its first roster sync is pending.
  children: Array<{
    studentGuid: string;
    fullName: string;
    classCode: string;
    classNum: number;
  }>;
  updatedAt: string;                     // ISO 8601
}
```

---

## Upstream Mashov API Reference (Backend Internal Use Only)

These are the upstream API calls made by the NestJS sync engine. The frontend never calls these.

| Method | Upstream Path | Used By |
|--------|--------------|---------|
| GET | `https://web.mashov.info/api/schools` | AuthController — school list for login form (proxied to frontend, no auth required) |
| GET | `https://web.mashov.info/students/login` | MashovSessionService — CSRF bootstrap |
| POST | `/api/login` | MashovSessionService — authenticate; also called by AuthController on user login |
| POST | `/api/user/recover` | MashovRecoveryService — password recovery step 1, send a code |
| POST | `/api/user/reset/{code}` | MashovRecoveryService — recovery step 2, single channel |
| POST | `/api/user/reset/verify/{code}/{code2}` | MashovRecoveryService — recovery step 2, two channels |
| POST | `/api/login/mfa/send` · `/api/login/mfa/verify` | MashovRecoveryService — MFA challenge |
| POST | `/api/loginDevice` | MashovRecoveryService — trusted-device re-login |
| POST | `/api/user/password` · `/api/user/username` | MashovRecoveryService — forced change paths |
| GET | `/api/user/notifications?skip=0&take=50` | NotificationSyncTask |
| GET | `/api/mail/counts?$select=unreadConversations` | MailCountSyncTask |
| GET | `/api/mail/inbox/conversations?skip=0&take=50` | InboxSyncTask |
| GET | `/api/students/{childGuid}/homework` | HomeworkSyncTask (per child) |
| GET | `/api/students/{studentGuid}/behave` | BehaviorSyncTask (per child) |
| GET | `/api/students/{studentId}/groups` | DailyGroupsTask (per child) |
| GET | `/api/students/{studentGuid}/lessonsCount` | DailyLessonsCountTask (per child) |
| GET | `/api/students/{childGuid}/messageBoard` | DailyMessageBoardTask (per child) |
| GET | `/api/achvas` | DailyAchvasTask |
| GET | `/api/user/details` | DailyUserDetailsTask |
| GET | `/api/mail/recipients` | DailyMailRecipientsTask (optional) |
| GET | `/api/mail/conversations/{conversationId}` | MailController — lazy detail fetch |
| PUT | `/api/mail/conversations/markAsUnread` | MailActionController — mark-unread proxy |
| PUT | `/api/mail/conversations/move/archive` | MailActionController — archive proxy |
| GET | `/api/students/{childGuid}/dailyBehave` | DailyBehaveSyncTask (feature-flagged) |
| GET | `/api/students/{studentId}/outBehave` | OutBehaveSyncTask (feature-flagged) |

### The `Referer` these calls send is per route

`MashovRecoveryService.headers()` sent `Referer: {baseUrl}/students/login` for
every route on the class. It now defaults to that and takes a per-route
override, because the parent is on a different page:

| Referer | Routes |
|---------|--------|
| `/students/login` | `/api/user/recover` (submitted from the login page's forgot-password form), MFA send/verify, `/api/loginDevice`, `/api/user/password`, `/api/user/username` |
| `/students/reset` | **`/api/user/reset/{code}` and `/api/user/reset/verify/...`** |

`/students/reset` is what the 2026-11-24 capture of the single-channel reset
records — see [`apis/post-api-user-reset-token.md`](../apis/post-api-user-reset-token.md).
Mashov has not been observed to reject a mismatched `Referer` on these routes,
so this is not by itself a cause of a refusal.

Both reset routes send the **`NonceRef` cookie Mashov mints at step 1**. This
paragraph previously claimed they were deliberately cookie-less, on the strength
of a capture that recorded no `Cookie` header; that was wrong, and it is the
reason a genuine code answered `INVALID_RECOVERY_CODE` in production. Without
the nonce Mashov answers `400 application/problem+json` with no `Reason` —
request validation, before the code is read — which our classifier rendered as a
bad code. See [`apis/post-api-user-reset-token.md`](../apis/post-api-user-reset-token.md)
for the 2026-11-25 incognito capture and the replay that proves it.

The nonce lives **ten minutes and is not refreshed**, which makes it a shorter
deadline than our own 15-minute recovery handle. It is carried in the encrypted
Redis state and never logged by value; the step-2 log lines carry
`nonce=present|ABSENT` instead.

`uniquId` is a different cookie — a login session — and is neither set nor sent
on these routes. That gap, documented on `headers()`, remains separate and open.

### Telegram link — POST /api/v1/digest/telegram-links

A parent cannot be messaged by a Telegram bot that they have not pressed START on, so the
START is unavoidable; what this route avoids is making them *also* find their chat id and
retype it. It mints a one-time code and returns the deep link that carries it. The parent taps
it, presses START, and the backend's long poller reads `message.chat.id` out of that update.
See ADR-0033.

```json
{
  "data": {
    "code": "32 hex chars",
    "deepLink": "https://t.me/<bot>?start=<code>",
    "botUsername": "string",
    "expiresAt": "2026-11-21T10:15:00Z"
  }
}
```

`botUsername` comes from Telegram's own `getMe`, cached in memory, rather than from
configuration: `NEXT_PUBLIC_*` is inlined at build time by Next, so a bot username set as a
runtime compose variable would never reach the browser — and asking the bot means the username
cannot drift from whatever token is deployed.

**The code is a credential.** A guessed code binds the guesser's own chat to a victim's
account, and they would then receive that family's children's behaviour reports. It is 16
random bytes, single-use, expires after `TELEGRAM_LINK_CODE_TTL_MINUTES` (15), and this route
is rate-limited to 10/min.

`400` for a `studentGuid` that is not on the active roster, `403` for one the caller's own
connections do not list — including a child no connection lists at all, which the read side
admits and this path does not (note 9). `503 TELEGRAM_NOT_CONFIGURED` when the server
has no `TELEGRAM_BOT_TOKEN` — rather than returning a `t.me/undefined` link that would send the
parent to Telegram to be told the bot does not exist.

### GET /api/v1/digest/telegram-links/:code

What the wizard polls while it waits for the START. Scoped to the caller's `userId` as well as
the code, so a code is never a bearer token for another user's link status.

```json
{
  "data": {
    "status": "pending | linked | expired",
    "linkedAt": "2026-11-21T10:05:00Z",
    "recipientCount": 1,
    "subscribedGuids": ["string"],
    "confirmationSent": true,
    "confirmationPending": false,
    "confirmationError": null,
    "deliveryEnabled": false
  }
}
```

A consumed code reads `linked` permanently, not `expired` once its TTL passes — the wizard polls
after the link already worked.

`confirmationSent` is the real proof: the confirmation message is sent server-side at the
instant the chat is proven reachable, by the link path and not by the digest cron.
`confirmationPending` is the third state between those two — the code is marked consumed before
the send is attempted, so a poll can legitimately land on neither sent nor failed, and the
client must wait there rather than report a failure. `deliveryEnabled` reflects `DIGEST_ENABLED`
**and** `DIGEST_DRY_RUN`, so the wizard's last step can say sending is turned off on this server
rather than promise briefings that will never arrive.

`subscribedGuids` is the children the server actually registered, scoped to this code's own
choice and to rows still switched on. It is **not** always what the parent ticked: a child whose
roster links moved between minting and START is skipped, and the client must name these rather
than its own selection or it will contradict the Telegram message the same link just sent.

Only a **private** chat is bound. A `/start` from a group or channel — which a forwarded deep
link reaches — is refused with a note and leaves the code unspent, because binding there would
send every future digest, naming a child, to everyone in that group.

### DELETE /api/v1/digest/telegram-links

Removes every `telegram` recipient row the caller owns, and their link codes. A parent's chat
id is personal data, so "disconnect" means it stops being stored, not that it is disabled.
Turning off one child stays `PATCH /api/v1/digest/recipients/:id`.

### POST /api/v1/digest/runs

Rate-limited to 5/min, tighter than the global 50/min, because it spends model tokens and
sends real messages. It is also listed in the frontend proxy's `SLOW_PATH_PREFIXES`, so it
gets the longer timeout rather than the 15 s default.

```json
{
  "data": [
    {
      "studentGuid": "string",
      "userId": "string (whose run this was)",
      "status": "sent | skipped_empty | skipped_stale | skipped_before_dismissal | skipped_unowned | failed | dry_run",
      "itemCount": 2,
      "recipientCount": 1,
      "usedLlm": true,
      "error": "string (only when status is failed)"
    }
  ]
}
```

One element per (child, subscribing parent). A manual run is already scoped to the caller, so
`userId` is theirs on every element; the cron produces one per subscriber.

`dryRun` renders and logs the message without sending it, and marks nothing as reported, so a
later real run still has something to say. It defaults to the `DIGEST_DRY_RUN` env var, which
itself defaults to `true`.

`skipped_before_dismissal` is in the union for completeness but cannot come back from *this*
endpoint: a manual run bypasses the per-child dismissal gate, because a parent pressing the
button is asking for the digest now (ADR-0040). It is what the cron's own early ticks report
for a child who is still in class.

### GET /api/v1/digest/deliveries

```json
{
  "data": [
    {
      "id": "string",
      "userId": "string",
      "studentGuid": "string",
      "reportFor": "2026-11-17",
      "runAt": "2026-11-17T13:00:04Z",
      "status": "sent | skipped_empty | skipped_stale | skipped_unowned | failed | dry_run",
      "itemCount": 2,
      "recipientCount": 1,
      "channel": "telegram",
      "messageText": "string (what was actually sent)",
      "usedLlm": true,
      "errorMessage": null
    }
  ],
  "pagination": { "page": 1, "limit": 20, "total": 7, "totalPages": 1 }
}
```

`recipientCount` is the number of chats actually reached. When two accounts link the same chat for
the same child, the second run of that pass suppresses the byte-identical resend: its row is
`status: "sent"` with `recipientCount: 0` and the suppression named in `errorMessage`.

**Scoped by user, not by subscribed child** (ADR-0035). It used to answer every row for every
child the caller held a recipient for, which in a two-parent household meant each parent could
read the other's `messageText` -- and that text now contains the other parent's own unanswered
consent forms. A run records whose it was, so that is the scope. `studentGuid` narrows it
further, within the caller's own rows.

`skipped_before_dismissal` never appears here. The cron's run result carries it, but a held
tick deliberately writes no delivery row: the hold is a scheduling decision rather than an
outcome, and a row per child per held hour would add a few noise rows a day and drown the
`skipped_empty` / `skipped_stale` signal this history exists to make readable (ADR-0040).
A held hour also claims nothing, so the next tick reports everything it would have.

`skipped_unowned` is the third: the run was refused at send time because that account no longer
owns that child -- the school it was connected through is gone, or the child has left the active
roster. The reason is in `errorMessage`. Nothing is deleted when this happens (revocation belongs
to the unlink path, and a transient roster gap must not drop a subscription), and the row is
written once per school day however many times the cron runs.

Every run writes a row, `status: "skipped_empty"` included. That is deliberate: without it a
quiet child is indistinguishable from a broken job. `skipped_stale` is the stronger version of
that — no items *and* the school data has not synced successfully for hours, so "nothing
happened today" would be a wrong thing to imply. Digest runs are **not** recorded in `sync_run`
— the freshness and source-health reads treat every row there as a sync source, so digest rows
would skew what the dashboard reports. (`GET /sync/status` no longer reads `sync_run` at all;
it reads the refresh envelope. The reason to keep digest rows out stands regardless.)

Scoped to the caller: a delivery row holds `messageText`, the rendered behavior remarks that
were sent to a parent, so the history returns only children the caller has recipient rows for.
`PATCH` and `DELETE` on a recipient are likewise restricted to the user who created it and
return 403 otherwise.


---

## Notes

1. **`PUT /api/v1/mail/conversations/mark-unread` and `PUT archive`** — these are proxy actions that call the upstream Mashov API directly and also update local `mail_conversation.isNew` state in DB. `mark-read`, `unarchive` are local-only operations.
2. **`GET /api/v1/mail/conversations/:id`** — the response includes sanitized HTML body. The first call for a conversation that has not been detail-fetched will be slightly slower (upstream proxy + sanitize + store). Subsequent calls return from DB.
3. **Notices** — only non-expired items are returned. `expirationDate` comparison is done server-side.
4. **Behavior `remark` and `justification` fields** — the backend suppresses the upstream default value `"ללא הערות"` and returns `null` instead. Frontend should treat `null` as "no comment".
5. **`POST /api/v1/sync/refresh`** — returns `202 Accepted` immediately. Sync runs asynchronously. Frontend should poll `GET /api/v1/settings/source-health` to observe progress.
6. **All list endpoints** — default limit 20, max limit 100. Exception: `/children/subjects`, `/children/notices`, `/children/grades`, and `/children/timetable` return full lists (no pagination needed at current data scale).
7. **Read/handled state** — implemented directly on items (`isNew`, `isArchived` fields on `homework_item` and `behavior_item`; `isNew` on `mail_conversation`). There is no separate `read_state` table in Phase 1. State is household-global.
8. **Digest deadlines** — the `צפי הגשה` date in a digest message is an *estimate*, never a due date. Mashov exposes no homework due-date field; the estimate comes from an explicit deadline written in the Hebrew text when there is one, else the group's next lesson from the timetable. ADR-0027 records this departure from the requirement not to promise due-soon logic.
9. **Digest ownership** — `digest_recipient` rows are the de-facto child → parent mapping, because `student` has no `userId` FK. Every route that creates one validates that `studentGuid` is on the **active** roster and that the caller's own connections list the child (`ownsStudentForDelivery`, the ADR-0031 link set), answering `400` and `403 FORBIDDEN` respectively; the creating `userId` is recorded and scopes every mutation and the delivery history. That check is deliberately **stricter than the read side**: `canSeeStudent` admits a child no connection lists, because on a read "ownership unknown" must not empty the app, but a write that starts pushing a child's conduct record to a messaging app refuses it — otherwise any authenticated parent could claim an unattributed child. The cost is that on a roster that has never been attributed, a parent must wait for a successful roster sync before subscribing. ADR-0033 closed the cross-household hole ADR-0026 had accepted.
10. **Timetable** — synced weekly (Sunday 03:00). The `day` field uses Israeli school week: 1=Sunday, 2=Monday, …, 6=Friday. Frontend should handle the case where `data` is empty (sync not yet run or source returned no data).

# Round 2: ship the baseline, then close what the scanner could not see

Source: user-provided plan, 2026-12-17. Spec: docs/ops/scan-findings-2026-12.md
(round 1 verdicts) + codequalitycheck.com report 7ce1be8f (2026-12-16, 75/100).

## Task 0 — Ship the existing branch (merge + live verify)
Merge feat/frontend-security-headers to master, let Coolify deploy, verify the
header set live and the PDF/image previews in a real browser.

## Task 1 — The API stops being cacheable (backend)
New backend/src/common/middleware/cache-control.middleware.ts exporting a plain
function; applied in backend/src/main.ts via app.use(...) right after
app.use(helmet()), before setGlobalPrefix. Sets `Cache-Control: no-store`.
Interfaces: produces the header on every backend response, including /health.
Expected: unit test red then green; curl shows no-store.

## Task 2 — Auth pages stop being cacheable (frontend)
Second export `noStoreHeaders` from frontend/src/lib/security-headers.ts, plus a
SEPARATE headers() rule `{ source: '/auth/:path*' }` in next.config.ts. Must not
touch the `/:path*` securityHeaders rule.
Interfaces: consumes nothing from Task 1. Produces noStoreHeaders for Task 6 tests.
Expected (VERIFY FIRST, real build): next build && next start, curl
localhost:3100/auth/sign-in -> cache-control: no-store; /_next/static/** keeps
immutable. Fallback if Next overrides: set it in middleware.ts.

## Task 3 — The landmark behind the skip-link finding (frontend)
CenteredShell renders the panel as <main id="main" tabIndex={-1}> keeping all
classes and data-shell-panel; skip link as first child of the shell, reusing
.skip-link, the Hebrew label and data-testid="skip-to-main" from AppShell.
Interfaces: consumes AppShell's label/testid conventions.

## Task 4 — A real 404 and an error boundary (frontend)
frontend/src/app/not-found.tsx (Hebrew, RTL, CenteredShell, link home) and
frontend/src/app/error.tsx ('use client', { error, reset }, retry).
Interfaces: consumes CenteredShell from Task 3 (now renders <main>).
global-error.tsx out of scope.

## Task 5 — DNS (Cloudflare zone mitya.dev 63687f9d656b0269b99c92d5a85e3e4e)
MX mashov.mitya.dev 0 "." ; TXT mashov.mitya.dev "v=spf1 -all". No _dmarc.

## Task 6 — Documentation
Extend docs/ops/scan-findings-2026-12.md with round 2's table, re-measured
brotli numbers, and the resolved slow-response. New
docs/adr/0050-no-store-by-default-on-api-responses.md + README row.

## Global Constraints
- .claude/rules/* apply (testing TDD, frontend, security, docker, api).
- Verification: npm run lint; npx tsc --noEmit in frontend/; unit; e2e
  (security-headers.spec.ts, a11y skip link, 404 under chromium-auth);
  attachments.spec.ts must stay green; docker compose up --build;
  npm audit --audit-level=high.
- Out of scope: nonce CSP, COEP, global-error.tsx, whether mashov-api needs to
  be public.

## Review Focus
- That the `/auth/:path*` no-store rule cannot leak into `/_next/static/**`.
- That `no-store` on every backend response breaks no existing consumer
  (SSE sync route, /health, image/attachment proxying).
- That <main> inside CenteredShell does not produce two <main> elements on any
  route, and that the skip link's href target exists.

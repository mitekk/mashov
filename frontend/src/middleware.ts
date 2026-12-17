import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// The matcher below also catches /api/v1/*, so the backend's @Public() auth
// endpoints must be listed here or sign-in would be redirected instead of
// proxied.
//
// "Public" here means ONLY "not gated by the parent session cookie" -- it is
// not a claim that anything is unauthenticated. The two /admin entries are the
// operator surface, and they have their own gate: Cloudflare Access in front
// (two self-hosted applications, one reusable email allowlist) and
// CloudflareAccessGuard verifying the forwarded JWT in the backend, which is
// the boundary that actually holds because this origin is reachable directly.
// Without these two entries an operator -- who has no mashov_session cookie --
// would be redirected to the PARENT sign-in page, and every /api/v1/admin call
// would 401 here before reaching the guard that should answer 403. This is the
// one place in this change that widens an auth allowlist; see ADR-0045 and
// docs/ops/admin-access-setup.md.
const PUBLIC_PATHS = [
  '/auth/',
  '/api/v1/auth/',
  '/_next/',
  '/api/health',
  '/admin',
  '/api/v1/admin/',
];

// Crawler and static-asset paths. These must answer with their real content to
// an anonymous request: redirecting /robots.txt or /sitemap.xml to an HTML
// sign-in page makes both unparseable to crawlers, and redirecting the favicon
// stops it rendering on the sign-in page itself.
const PUBLIC_FILES = [
  '/robots.txt',
  '/sitemap.xml',
  '/favicon.ico',
  '/favicon.svg',
  '/manifest.json',
  // The generated Open Graph card (app/opengraph-image.tsx). Every social
  // crawler that unfurls a link fetches this anonymously, so gated it answers
  // 307 to an HTML sign-in page and the card never renders anywhere.
  '/opengraph-image',
];

function isPublicPath(pathname: string): boolean {
  return (
    PUBLIC_FILES.includes(pathname) ||
    PUBLIC_PATHS.some((prefix) => pathname.startsWith(prefix))
  );
}

/**
 * `no-store` on a response this middleware generates ITSELF.
 *
 * ADR-0050 makes every API response `no-store` at the backend, and the proxy
 * route copies upstream headers, so anything the backend answers is covered.
 * These two responses are the gap: the gate answers before the proxy runs, so
 * there is no upstream response to copy a header from. Measured on production
 * after the round-2 deploy -- `/api/v1/sync/data-version` carried `no-store` on
 * `mashov-api.mitya.dev` and nothing through `mashov.mitya.dev`.
 *
 * Neither status is heuristically cacheable (RFC 9111 section 4.2.2 lists
 * neither 401 nor 307), so no cache should have stored either one regardless --
 * this closes the gap between what the ADR claims and what the headers say, and
 * removes the need to re-derive that reasoning the next time someone measures.
 * The redirect matters slightly more than the 401: its `next` parameter carries
 * the path the parent asked for, which can name a child.
 *
 * Only these two. `NextResponse.next()` is deliberately untouched -- setting a
 * header there would apply it to every authenticated page and asset that passes
 * the gate, which is the `/_next/static/**` mistake ADR-0050 already refused
 * once for the global `next.config` rule.
 */
function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const e2eBypassEnabled = process.env.ENABLE_E2E_AUTH_BYPASS === '1';
  const e2eBypassHeader = request.headers.get('x-mashov-e2e-auth-bypass');
  const e2eBypassAgent =
    request.headers.get('user-agent')?.includes('mashov-e2e-browser') ?? false;
  if (e2eBypassEnabled && (e2eBypassHeader === '1' || e2eBypassAgent)) {
    return NextResponse.next();
  }

  const sessionCookie = request.cookies.get('mashov_session');

  if (!sessionCookie) {
    // API calls must fail with a status the client can act on. Redirecting them
    // would hand the fetch an HTML sign-in page with a 200.
    if (pathname.startsWith('/api/')) {
      return noStore(
        NextResponse.json(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Not authenticated',
              details: [],
            },
          },
          { status: 401 },
        ),
      );
    }

    const signInUrl = new URL('/auth/sign-in', request.url);
    signInUrl.searchParams.set('next', pathname);
    return noStore(NextResponse.redirect(signInUrl));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|manifest.json).*)',
  ],
};

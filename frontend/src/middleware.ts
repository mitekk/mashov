import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { cspFor } from './lib/security-headers';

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

/**
 * A fresh nonce, 16 random bytes in base64.
 *
 * `crypto.getRandomValues` rather than `Math.random`: a predictable nonce is a
 * nonce an attacker can write into injected markup, which would leave the
 * policy no better than the `'unsafe-inline'` it replaced. 128 bits is the
 * floor CSP3 recommends, and standard base64 of 16 bytes lands inside
 * `get-script-nonce-from-header.js`'s `/^[A-Za-z0-9+/_-]+={0,2}$/`.
 *
 * `btoa` and not `Buffer`: this file runs in the Edge runtime, which has no
 * Node globals.
 */
function createNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/**
 * The per-request CSP, on the response and on the request Next will render from.
 *
 * TWO PLACES, FOR TWO READERS, and neither is optional:
 *
 *  - The RESPONSE header is the policy the browser enforces. `next.config.ts`
 *    no longer sends one; if it did, the browser would enforce the intersection
 *    of both and nothing inline would run.
 *  - The REQUEST header is how the nonce reaches Next. `app-render.js:109`
 *    reads `content-security-policy` off the incoming request and extracts the
 *    nonce itself, then stamps it on every script it injects -- the bootstrap
 *    and the per-build `self.__next_f.push(...)` flight chunks included. Next
 *    does not read `x-nonce`; that one is for `layout.tsx`, which writes the
 *    theme bootstrap, the ld+json block and `<GoogleAnalytics>` by hand.
 *
 * SET UNCONDITIONALLY, BEFORE ANY BRANCH. Because Next trusts an inbound
 * `content-security-policy` request header, a client could otherwise hand it
 * `script-src 'nonce-attackerchosen'` and have that stamped onto the real
 * scripts -- handing the attacker a nonce the response's own policy accepts.
 * Overwriting the header on every path, public ones included, is what closes
 * that; `new Headers(request.headers)` copies, then `set` replaces.
 */

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const nonce = createNonce();
  const policy = cspFor({ nonce });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('content-security-policy', policy);
  // Next's extractor reads
  // `headers['content-security-policy'] || headers['content-security-policy-report-only']`
  // (app-render.js:108), so report-only is a SECOND nonce source. The `set`
  // above shadows it today, which leaves the protection resting on an `||` in
  // Next internals; deleting it makes the overwrite unconditional.
  requestHeaders.delete('content-security-policy-report-only');
  requestHeaders.set('x-nonce', nonce);

  /** Every response this function returns, carrying the policy it just minted. */
  const withCsp = (response: NextResponse): NextResponse => {
    response.headers.set('Content-Security-Policy', policy);
    return response;
  };

  /** A pass through the gate, with the nonce forwarded to the renderer. */
  const pass = () => withCsp(NextResponse.next({ request: { headers: requestHeaders } }));

  if (isPublicPath(pathname)) {
    return pass();
  }

  const e2eBypassEnabled = process.env.ENABLE_E2E_AUTH_BYPASS === '1';
  const e2eBypassHeader = request.headers.get('x-mashov-e2e-auth-bypass');
  const e2eBypassAgent =
    request.headers.get('user-agent')?.includes('mashov-e2e-browser') ?? false;
  if (e2eBypassEnabled && (e2eBypassHeader === '1' || e2eBypassAgent)) {
    return pass();
  }

  const sessionCookie = request.cookies.get('mashov_session');

  if (!sessionCookie) {
    // API calls must fail with a status the client can act on. Redirecting them
    // would hand the fetch an HTML sign-in page with a 200.
    if (pathname.startsWith('/api/')) {
      return withCsp(
        noStore(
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
        ),
      );
    }

    const signInUrl = new URL('/auth/sign-in', request.url);
    signInUrl.searchParams.set('next', pathname);
    return withCsp(noStore(NextResponse.redirect(signInUrl)));
  }

  return pass();
}

/**
 * EXCLUDE ONLY WHAT CANNOT RETURN A DOCUMENT.
 *
 * This list stopped being a performance tweak the moment the CSP moved out of
 * `next.config.ts`: a path excluded here now gets no policy at all, and
 * nothing clears the inbound `content-security-policy` request header Next
 * trusts as its nonce source.
 *
 * `favicon.ico` and `manifest.json` used to be excluded and must not be.
 * Measured: there is no `public/favicon.ico` and no `app/favicon.ico` -- only
 * `favicon.svg` -- so `/favicon.ico` falls through to the App Router and
 * renders `not-found.tsx` THROUGH the root layout, answering 404 with a full
 * HTML document. Excluded, it carried none of this policy, and a request
 * sending `content-security-policy: script-src 'nonce-attackerchosen'` had
 * that nonce stamped onto 26 of Next's injected scripts. Both are listed in
 * PUBLIC_FILES above, so they take the first branch and cost one `startsWith`.
 *
 * The two that stay are safe because a CSP governs the document that LOADS a
 * script, never the script file's own response: `/_next/static/*` answers an
 * asset or a `text/plain` 404, `/_next/image` an image or a 400.
 */
export const config = {
  matcher: [
    '/((?!_next/static|_next/image).*)',
  ],
};

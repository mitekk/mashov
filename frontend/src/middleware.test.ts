import { describe, expect, it } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

import { middleware } from './middleware';

/**
 * The gate answers BEFORE the proxy route, so the backend's `no-store` never
 * exists to be copied.
 *
 * ADR-0050 puts `no-store` on every API response, and `main.ts` delivers that
 * for everything the backend answers. But an unauthenticated `/api/*` request
 * never reaches the backend: this middleware returns its own 401 and the
 * request stops here. Measured on production after the round-2 deploy --
 * `mashov-api.mitya.dev/api/v1/sync/data-version` carried `cache-control:
 * no-store`, the same path through `mashov.mitya.dev` carried none, and the
 * absent `etag` was the tell that no upstream response was involved.
 *
 * The whole e2e suite is blind to this branch by construction: every project
 * in `playwright.config.ts` sets `userAgent: 'mashov-e2e-browser'` and
 * `x-mashov-e2e-auth-bypass: 1`, so every e2e request takes the bypass above
 * this code. These tests reach the function directly, which is the only layer
 * that can see it.
 */
function apiRequest(path: string): NextRequest {
  return new NextRequest(new URL(path, 'https://mashov.mitya.dev'));
}

describe('middleware — Cache-Control on self-generated responses', () => {
  it('sends no-store on the 401 it returns for an unauthenticated API call', () => {
    const response = middleware(apiRequest('/api/v1/sync/data-version'));

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on the sign-in redirect it returns for a page', () => {
    const response = middleware(apiRequest('/children/abc/grades'));

    expect(response.status).toBe(307);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('leaves the response alone on a public path, so next.config still governs it', () => {
    const response = middleware(apiRequest('/auth/sign-in'));

    expect(response.headers.get('cache-control')).toBeNull();
  });
});

/**
 * …and the nonce, which is the only reason middleware touches the CSP at all.
 *
 * ADR-0051 moved `Content-Security-Policy` out of `next.config.ts` and in here,
 * because a nonce is per-request by definition and `headers()` is static. Two
 * things have to be true for that to work, and neither is visible in a header
 * dump:
 *
 *  - The nonce has to reach Next, and Next does not read `x-nonce`. It reads
 *    the `content-security-policy` REQUEST header
 *    (`app-render.js:109` -> `get-script-nonce-from-header.js`) and extracts
 *    the nonce itself, then stamps it on every script it injects -- including
 *    the `self.__next_f.push(...)` flight chunks ADR-0049 called unhashable.
 *    That is the whole reason this approach is viable rather than theoretical.
 *  - The nonce has to reach `layout.tsx`, which reads `x-nonce` for the theme
 *    bootstrap, the ld+json block and `<GoogleAnalytics>`.
 *
 * The browser-level proof lives in `tests/e2e/csp-nonce.spec.ts`; this layer is
 * what names the cause when it breaks.
 */
function pageRequest(path: string, headers?: Record<string, string>): NextRequest {
  return new NextRequest(new URL(path, 'https://mashov.mitya.dev'), { headers });
}

/** The forwarded request headers, as `NextResponse.next({ request })` encodes them. */
function forwardedRequestHeader(response: NextResponse, name: string): string | null {
  return response.headers.get(`x-middleware-request-${name}`);
}

describe('middleware — the per-request CSP nonce', () => {
  it('sends a CSP whose script-src carries a nonce and no unsafe-inline', () => {
    const response = middleware(pageRequest('/auth/sign-in'));
    const csp = response.headers.get('content-security-policy');

    expect(csp).toBeTruthy();
    expect(csp).toMatch(/script-src [^;]*'nonce-[A-Za-z0-9+/_-]+={0,2}'/);
    // Scoped to script-src on purpose: `style-src 'unsafe-inline'` is still
    // there and still out of scope (dynamic `style` attributes in
    // SyncingPageClient and the timetable, plus the `srcdoc` print frame's
    // <style> blocks). Asserting it is absent from the whole header would
    // couple this test to that separate decision.
    expect(/script-src[^;]*/.exec(csp!)![0]).not.toContain("'unsafe-inline'");
  });

  it('sends exactly one CSP header, because a browser intersects two', () => {
    // `next.config.ts` no longer sends one; if it ever does again, the policies
    // are intersected and nothing inline runs. Node lowercases and joins
    // repeated headers with ', ', so a second value shows up as a comma inside
    // this one string.
    const csp = middleware(pageRequest('/home')).headers.get('content-security-policy');

    expect(csp!.split('script-src').length - 1, 'two policies were merged').toBe(1);
  });

  it('forwards the nonce to Next on the request header Next actually reads', () => {
    // NOT `x-nonce`: `get-script-nonce-from-header.js` parses
    // `content-security-policy` off the request and takes the first `'nonce-…'`
    // source in `script-src`. Without this, Next's own injected scripts -- the
    // bootstrap and every flight chunk -- carry no nonce and the page never
    // hydrates under this policy.
    const response = middleware(pageRequest('/auth/sign-in'));

    const forwarded = forwardedRequestHeader(response, 'content-security-policy');
    expect(forwarded).toBeTruthy();
    expect(forwarded).toBe(response.headers.get('content-security-policy'));
  });

  it('forwards x-nonce too, which is what layout.tsx reads', () => {
    // The theme bootstrap, the ld+json block and <GoogleAnalytics> are written
    // by us, not injected by Next, so they need the raw value rather than the
    // policy to parse. A missing x-nonce means the bootstrap never runs and
    // dark mode flashes light before paint -- silent in every header assertion.
    const response = middleware(pageRequest('/auth/sign-in'));
    const nonce = forwardedRequestHeader(response, 'x-nonce');

    expect(nonce).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(response.headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`);
  });

  it('mints a different nonce for every request', () => {
    // A nonce reused across requests is a nonce an attacker can read from one
    // response and write into the next -- which is the whole threat model this
    // replaced `'unsafe-inline'` to address.
    const first = forwardedRequestHeader(middleware(pageRequest('/auth/sign-in')), 'x-nonce');
    const second = forwardedRequestHeader(middleware(pageRequest('/auth/sign-in')), 'x-nonce');

    expect(first).not.toBe(second);
  });

  it('overwrites a client-supplied content-security-policy request header', () => {
    // THE ATTACK THIS DESIGN OPENS IF GOT WRONG. Next trusts an INBOUND
    // `content-security-policy` request header as the source of the nonce. A
    // request carrying `script-src 'nonce-attacker'` would otherwise have that
    // value stamped onto Next's scripts -- and the attacker would know a nonce
    // the response's own policy also has to accept. Setting the header
    // unconditionally, before any branch, is what closes it.
    const response = middleware(
      pageRequest('/auth/sign-in', {
        'content-security-policy': "script-src 'nonce-YXR0YWNrZXI='",
      }),
    );

    expect(forwardedRequestHeader(response, 'content-security-policy')).not.toContain(
      'nonce-YXR0YWNrZXI=',
    );
    expect(response.headers.get('content-security-policy')).not.toContain('nonce-YXR0YWNrZXI=');
  });

  it('sends the CSP on the gate\'s own redirect and 401 as well', () => {
    // A redirect has no document for a policy to govern, so this buys nothing
    // directly -- but it means "every response middleware returns carries the
    // policy" is a rule with no exceptions to remember, and the 401 is a JSON
    // body that some future handler could render.
    expect(
      middleware(pageRequest('/children/abc/grades')).headers.get('content-security-policy'),
    ).toBeTruthy();
    expect(
      middleware(pageRequest('/api/v1/sync/data-version')).headers.get(
        'content-security-policy',
      ),
    ).toBeTruthy();
  });
});

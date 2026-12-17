import { test, expect, type APIRequestContext } from '@playwright/test';

/**
 * The security-header baseline, on the wire.
 *
 * `frontend/src/lib/security-headers.test.ts` proves the list says what we
 * meant and that `next.config.ts` hands it to Next. Only this layer can prove
 * the headers survive a real build, a real `next start` inside the container,
 * and the proxy in front of it -- which is where a `headers()` block that
 * silently matched nothing would show up.
 *
 * Shaped like seo.spec.ts: `request.get()` plus `response.headers()`, no page
 * needed. Headers are not a rendering concern and a browser context would only
 * add a navigation to go wrong.
 */

/** Lowercased by Playwright, so compare in lower case throughout. */
const REQUIRED_HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

async function headersFor(
  request: APIRequestContext,
  path: string,
): Promise<Record<string, string>> {
  const response = await request.get(path);
  expect(response.status(), `${path} should answer 200`).toBe(200);
  return response.headers();
}

/**
 * A hashed asset URL, read out of the page rather than guessed.
 *
 * `/_next/static/**` filenames carry a build hash, so there is no stable path
 * to hard-code, and the middleware matcher deliberately excludes this prefix --
 * which makes it the one surface where a header that came from middleware
 * rather than from `headers()` would be missing.
 */
async function anyStaticAssetPath(request: APIRequestContext): Promise<string> {
  const html = await (await request.get('/auth/sign-in')).text();
  const match = /"(\/_next\/static\/[^"]+\.js)"/.exec(html);
  expect(match, 'no /_next/static/*.js URL found in the sign-in HTML').not.toBeNull();
  return match![1];
}

test.describe('security headers', () => {
  test('sign-in carries the whole baseline', async ({ request }) => {
    const headers = await headersFor(request, '/auth/sign-in');

    for (const [key, value] of Object.entries(REQUIRED_HEADERS)) {
      expect(headers[key], `${key} on /auth/sign-in`).toBe(value);
    }
  });

  test('sign-in carries a CSP that bounds scripts, framing and form targets', async ({
    request,
  }) => {
    const csp = (await headersFor(request, '/auth/sign-in'))['content-security-policy'];

    expect(csp).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("object-src 'none'");
    // The dev server adds 'unsafe-eval' because webpack wraps every module in
    // eval(). This suite runs against a production image, which must not.
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
    // Deliberately absent: it rewrites same-origin fetches to https://, and
    // this stack answers on plain HTTP at a non-localhost host. See the note in
    // frontend/src/lib/security-headers.ts -- it cost a full e2e run.
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  test('the CSP still allows the schemes the attachment preview renders with', async ({
    request,
  }) => {
    // The regression this whole change risks. A preview that stops rendering
    // does so silently -- no console error, just an empty frame -- and
    // attachments.spec.ts is what proves the pixels; this proves the policy
    // that governs them, so a failure here names the cause directly.
    const csp = (await headersFor(request, '/auth/sign-in'))['content-security-policy'];

    expect(csp).toMatch(/img-src[^;]*\bblob:/);
    expect(csp).toMatch(/img-src[^;]*\bdata:/);
    expect(csp).toMatch(/frame-src[^;]*\bblob:/);
  });

  test('static assets carry the baseline too, though middleware never sees them', async ({
    request,
  }) => {
    // `config.matcher` in middleware.ts excludes `_next/static`, so if these
    // headers ever came from middleware instead of `headers()` this is the
    // request that would arrive bare.
    const assetPath = await anyStaticAssetPath(request);
    const headers = await headersFor(request, assetPath);

    expect(headers['content-security-policy'], `CSP on ${assetPath}`).toBeTruthy();
    for (const [key, value] of Object.entries(REQUIRED_HEADERS)) {
      expect(headers[key], `${key} on ${assetPath}`).toBe(value);
    }
  });

  test('API responses are covered, by this app or by the backend behind it', async ({
    request,
  }) => {
    // `/api/v1/**` goes through a route handler that copies the upstream
    // response's headers wholesale, and the backend runs helmet() -- so these
    // paths were already covered before this change, and may now carry two
    // values for some of them. Either way the assertion is that the protection
    // is present, not which layer put it there.
    const headers = await headersFor(request, '/api/v1/auth/schools');

    expect(headers['content-security-policy']).toBeTruthy();
    expect(headers['x-content-type-options']).toContain('nosniff');
    expect(headers['referrer-policy']).toContain('no-referrer');
  });

  test('no response advertises the framework', async ({ request }) => {
    const assetPath = await anyStaticAssetPath(request);

    for (const path of ['/auth/sign-in', assetPath]) {
      const headers = await headersFor(request, path);
      expect(headers['x-powered-by'], `x-powered-by on ${path}`).toBeUndefined();
    }
  });
});

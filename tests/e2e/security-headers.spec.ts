import {
  test,
  expect,
  type APIRequestContext,
  type PlaywrightWorkerArgs,
} from '@playwright/test';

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

/**
 * A request context that the e2e auth bypass cannot see.
 *
 * `playwright.request.newContext()` INHERITS the project's `use` options, so a
 * context created with `{ baseURL }` alone still carries
 * `userAgent: 'mashov-e2e-browser'` and `x-mashov-e2e-auth-bypass: 1` from
 * `playwright.config.ts` -- and `middleware.ts` honours either one. Both
 * markers have to be overridden explicitly, which is what this does.
 *
 * This was learned the expensive way: the first version of these tests passed
 * locally and against production, and failed in CI. The difference is not the
 * test, it is `ENABLE_E2E_AUTH_BYPASS` -- unset in both places where it passed,
 * `1` in the Docker stack CI runs against. The bypass needs the env var AND a
 * marker, so neutralising the markers is what makes the test mean the same
 * thing everywhere.
 */
async function anonymousContext(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string | undefined,
): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL,
    userAgent: 'mashov-gate-probe',
    extraHTTPHeaders: { 'x-mashov-e2e-auth-bypass': 'deliberately-not-1' },
  });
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

  test('the auth routes are not storable, overriding the prerender lifetime', async ({
    request,
  }) => {
    // THE CLAIM THIS TEST EXISTS TO FALSIFY. It is widely repeated -- and Next's
    // own older docs say -- that a `Cache-Control` set in `next.config` is
    // overwritten for App Router pages. In 15.5.29 it is not:
    // `send-payload.js:59` only sets the computed value when the response does
    // not already carry one. But reading the source is not measuring it, and
    // `/auth/sign-in` is prerendered (`x-nextjs-prerender: 1`), so without the
    // guard this answers `s-maxage=31536000` -- the single most important
    // assertion in this file, because it is the one a Next upgrade can quietly
    // reverse.
    for (const path of ['/auth/sign-in', '/auth/forgot-password']) {
      const headers = await headersFor(request, path);
      expect(headers['cache-control'], `cache-control on ${path}`).toBe('no-store');
    }
  });

  test('covers the add-school page too, which is not under /auth', async ({ request }) => {
    // The criterion in `noStoreHeaders` is "handles a credential", and
    // `/more/schools/new` collects a Mashov username and password for a second
    // school without sharing the `/auth` prefix -- so it needs its own rule, and
    // a second rule is the thing most likely to be dropped as redundant.
    const headers = await headersFor(request, '/more/schools/new');

    expect(headers['cache-control']).toBe('no-store');
  });

  test('keeps the whole baseline on a path that TWO rules match', async ({ request }) => {
    // The regression a second `headers()` rule risks. If Next applied only the
    // narrowest matching rule rather than merging all of them, `/auth/sign-in`
    // would answer `no-store` and NO CSP -- closing this round's finding by
    // reopening the previous round's, on the one page an anonymous scanner can
    // reach. The test above already proves `no-store` arrives; this proves it
    // did not arrive INSTEAD of the baseline.
    const headers = await headersFor(request, '/auth/sign-in');

    expect(headers['cache-control']).toBe('no-store');
    expect(headers['content-security-policy']).toBeTruthy();
    for (const [key, value] of Object.entries(REQUIRED_HEADERS)) {
      expect(headers[key], `${key} must survive the second matching rule`).toBe(value);
    }
  });

  test('static assets keep the immutable lifetime the no-store rule must not reach', async ({
    request,
  }) => {
    // The other half of the same change. `securityHeaders` is applied at
    // `/:path*`, assets included, so `no-store` had to go in a SECOND rule
    // scoped to `/auth/**`. If someone folds the two lists together the headers
    // all still arrive and nothing errors -- the only symptom is that every
    // hashed chunk is refetched on every navigation. This is what notices.
    const headers = await headersFor(request, await anyStaticAssetPath(request));

    expect(headers['cache-control']).toContain('immutable');
    expect(headers['cache-control']).not.toContain('no-store');
  });

  test('API responses are not storable either, which no scanner can check', async ({
    request,
  }) => {
    // The finding behind the backend middleware. `/api/v1/auth/schools` answered
    // with an `ETag` and no `Cache-Control` at all, and a response with a
    // validator and no freshness directive is storable -- so an authenticated
    // answer could sit in the on-disk cache of a shared device. Asserted through
    // the proxy, because the proxy copying upstream headers is the only reason
    // a backend-side fix reaches the browser at all.
    const headers = await headersFor(request, '/api/v1/auth/schools');

    expect(headers['cache-control']).toBe('no-store');
  });

  test('the gate\'s own 401 is not storable, on the one path no bypass covers', async ({
    playwright,
    baseURL,
  }) => {
    // Found on PRODUCTION, after round 2 deployed -- not by any test here, and
    // for a structural reason worth keeping: EVERY project in
    // `playwright.config.ts` sets `userAgent: 'mashov-e2e-browser'` and
    // `x-mashov-e2e-auth-bypass: 1`, so every other request in this suite takes
    // the bypass branch at the top of `middleware.ts` and never reaches the
    // unauthenticated gate below it. The whole suite is blind to that branch by
    // construction.
    //
    // So this test builds its own context with both markers overridden --
    // see `anonymousContext`, which explains why `{ baseURL }` alone is NOT
    // enough. That is the point of the test: the `request` fixture cannot reach
    // this code path, and a future reader who "simplifies" this back to the
    // fixture will get a green test that proves nothing.
    //
    // The gate answers before the proxy route runs, so the backend's `no-store`
    // never exists to be copied -- the absent `etag` was the tell when this was
    // measured.
    const anonymous = await anonymousContext(playwright, baseURL);

    try {
      const response = await anonymous.get('/api/v1/sync/data-version');

      expect(response.status(), 'should be the gate, not the backend').toBe(401);
      expect(response.headers()['etag'], 'an etag would mean this came from upstream').toBeUndefined();
      expect(response.headers()['cache-control']).toBe('no-store');
    } finally {
      await anonymous.dispose();
    }
  });

  test('the gate\'s sign-in redirect is not storable either', async ({
    playwright,
    baseURL,
  }) => {
    // Same gate, the page half. Its `next` parameter carries the path the
    // parent asked for, which can name a child.
    const anonymous = await anonymousContext(playwright, baseURL);

    try {
      const response = await anonymous.get('/home', { maxRedirects: 0 });

      expect(response.status()).toBe(307);
      expect(response.headers()['cache-control']).toBe('no-store');
    } finally {
      await anonymous.dispose();
    }
  });

  test('no response advertises the framework', async ({ request }) => {
    const assetPath = await anyStaticAssetPath(request);

    for (const path of ['/auth/sign-in', assetPath]) {
      const headers = await headersFor(request, path);
      expect(headers['x-powered-by'], `x-powered-by on ${path}`).toBeUndefined();
    }
  });
});

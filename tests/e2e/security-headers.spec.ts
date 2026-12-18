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

/**
 * A raw request, owned by nothing.
 *
 * These two tests need a request that is NOT authenticated and NOT marked with
 * the e2e auth bypass, and getting that from Playwright turned out to be
 * harder than it looks: `playwright.request.newContext()` picks up state from
 * the project's `use` block, and two rounds of overriding the parts I could
 * name still arrived at the gate having been passed -- in CI the 401 came back
 * carrying an upstream `etag` and `/home` answered 200.
 *
 * So this uses `fetch` directly. It has no cookie jar, no inherited headers and
 * no relationship to `playwright.config.ts`, which is the entire requirement.
 * `redirect: 'manual'` is what lets the 307 be observed rather than followed.
 *
 * Do not "modernise" this back onto an APIRequestContext. The point of these
 * two tests is to reach a branch that every configured Playwright request is
 * steered away from; a fixture that quietly carries the project's state
 * produces a green test that proves nothing.
 */
async function rawGet(baseURL: string | undefined, path: string): Promise<Response> {
  expect(baseURL, 'baseURL is required to build the absolute URL').toBeTruthy();
  return fetch(new URL(path, baseURL).toString(), {
    redirect: 'manual',
    headers: { 'user-agent': 'mashov-gate-probe' },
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
    // `'none'`, not `'self'`: `default-src` is the fallback for every fetch
    // directive the policy does not name, and all of them are named.
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("media-src 'none'");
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

  test('sign-in carries a per-request nonce and no unsafe-inline on script-src', async ({
    request,
  }) => {
    // THE ROUND-3 HIGH, on the wire. The unit suite proves `cspFor` builds the
    // nonce; only this layer proves middleware mints one, sends it, and that
    // `next.config.ts` is not quietly sending a second policy alongside it.
    const response = await request.get('/auth/sign-in');
    expect(response.status()).toBe(200);
    const csp = response.headers()['content-security-policy'];

    const scriptSrc = /script-src[^;]*/.exec(csp)?.[0];
    expect(scriptSrc, 'no script-src directive at all').toBeTruthy();
    expect(scriptSrc).toMatch(/'nonce-[A-Za-z0-9+/_-]+={0,2}'/);
    // Scoped to script-src: `style-src 'unsafe-inline'` is a separate,
    // still-open decision (dynamic style attributes and the srcdoc print
    // frame), and asserting on the whole header would fail for that reason.
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  test('sends exactly ONE CSP header, so the browser enforces no intersection', async ({
    request,
  }) => {
    // The regression that moving the policy into middleware risks most. If
    // `next.config.ts` ever sends one again, the browser enforces the
    // INTERSECTION of both -- a directive set with no nonce in it -- and
    // nothing inline runs. Node joins repeated headers with ', ', so a second
    // policy shows up as a second `script-src` inside one string.
    const csp = (await headersFor(request, '/auth/sign-in'))['content-security-policy'];

    expect(csp.split('script-src').length - 1, 'two policies were merged').toBe(1);
    expect(csp.split('default-src').length - 1).toBe(1);
  });

  test('mints a different nonce on every request, not one per build', async ({ request }) => {
    // A nonce baked at build time is a nonce an attacker reads off one response
    // and writes into the next, which would leave the policy no stronger than
    // the `'unsafe-inline'` it replaced.
    const nonceOf = async () => {
      const csp = (await headersFor(request, '/auth/sign-in'))['content-security-policy'];
      return /'nonce-([A-Za-z0-9+/_-]+={0,2})'/.exec(csp)?.[1];
    };

    const [first, second] = [await nonceOf(), await nonceOf()];
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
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

  test('the /favicon.ico 404 is an HTML document, so it carries the policy too', async ({
    request,
  }) => {
    // A HOLE THIS CHANGE OPENED AND THIS TEST CLOSES. There is no
    // `public/favicon.ico` and no `app/favicon.ico` -- only `favicon.svg` --
    // so this path falls through to the App Router and renders
    // `not-found.tsx` through the root layout: a full HTML body, answered 404,
    // reachable anonymously. `config.matcher` used to exclude it, which was
    // harmless while `next.config.ts` sent the CSP on `/:path*` and became a
    // document with NO policy the moment middleware took the header over.
    //
    // Worse than "no policy": Next trusts an inbound `content-security-policy`
    // request header as its nonce source, and on an unmatched path nothing
    // overwrites it. Measured before the fix -- this request stamped
    // `'nonce-attackerchosen'` onto 26 of Next's injected <script> tags.
    const response = await request.get('/favicon.ico', {
      headers: { 'content-security-policy': "script-src 'nonce-YXR0YWNrZXJjaG9zZW4='" },
    });

    expect(response.headers()['content-type'], 'not a document any more?').toContain('text/html');
    const csp = response.headers()['content-security-policy'];
    expect(csp, 'an HTML document with no CSP').toBeTruthy();
    expect(csp).toMatch(/'nonce-[A-Za-z0-9+/_-]+={0,2}'/);
    expect(csp, 'the client chose the nonce').not.toContain('YXR0YWNrZXJjaG9zZW4=');
    expect(await response.text(), 'the client chose the nonce').not.toContain(
      'YXR0YWNrZXJjaG9zZW4=',
    );
  });

  test('static assets carry the baseline too, though middleware never sees them', async ({
    request,
  }) => {
    // `config.matcher` in middleware.ts excludes `_next/static`, so if these
    // headers ever came from middleware instead of `headers()` this is the
    // request that would arrive bare.
    const assetPath = await anyStaticAssetPath(request);
    const headers = await headersFor(request, assetPath);

    // NO CSP here, and that is the accepted cost of the nonce rather than an
    // oversight. The policy is per-request now, so it comes from middleware,
    // and `config.matcher` excludes `_next/static` -- which is the right place
    // to lose it: a CSP applies to the DOCUMENT that loads a script, never to
    // the script file's own response. The seven below are what matter on an
    // asset, and they still arrive from `headers()`.
    expect(headers['content-security-policy'], `CSP on ${assetPath}`).toBeUndefined();
    for (const [key, value] of Object.entries(REQUIRED_HEADERS)) {
      expect(headers[key], `${key} on ${assetPath}`).toBe(value);
    }
  });

  test('API responses are covered, by this app or by the backend behind it', async ({
    request,
  }) => {
    // `/api/v1/**` goes through a route handler that copies the upstream
    // response's headers wholesale, and the backend runs helmet() -- so these
    // paths were already covered before this change. They do NOT end up with
    // two CSPs: `send-response.js` appends a route-handler header only when
    // the name is in `headersWithMultipleValuesAllowed` or absent, and
    // `content-security-policy` is in neither case here, so helmet's upstream
    // policy is dropped in favour of the middleware's stricter one. Either way
    // the assertion is that the protection is present, not which layer put it
    // there.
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
    // not already carry one. But reading the source is not measuring it, which
    // is why this is asserted on the wire.
    //
    // ADR-0051 WEAKENED THE ORIGINAL REASON, and the test is kept anyway. It
    // used to read "`/auth/sign-in` is prerendered (`x-nextjs-prerender: 1`),
    // so without the guard this answers `s-maxage=31536000`". That route is
    // dynamic now, and a dynamic render's own default is already
    // `private, no-cache, no-store, max-age=0, must-revalidate`. So the gap
    // this closes is narrower than it was -- but the rule in `next.config.ts`
    // is still the only thing that states `no-store` deliberately, and it is
    // still what a Next upgrade or a return to prerendering could quietly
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
    // Still truthy, though it now comes from middleware rather than from either
    // `headers()` rule -- which is itself worth asserting here: the two layers
    // have to coexist on this exact path.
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
    baseURL,
  }) => {
    // Found on PRODUCTION, after round 2 deployed -- not by any test here, and
    // for a structural reason worth keeping: EVERY project in
    // `playwright.config.ts` sets `userAgent: 'mashov-e2e-browser'` and
    // `x-mashov-e2e-auth-bypass: 1`, and the authenticated projects carry a
    // `storageState` on top of that. So every other request in this suite
    // either takes the bypass branch at the top of `middleware.ts` or arrives
    // with a session -- either way it never reaches the unauthenticated gate
    // below. The suite is blind to that branch by construction.
    //
    // The gate answers before the proxy route runs, so the backend's
    // `no-store` never exists to be copied. An `etag` here is the tell that
    // the request was NOT answered by the gate, which is why it is asserted.
    const response = await rawGet(baseURL, '/api/v1/sync/data-version');

    expect(response.status, 'should be the gate, not the backend').toBe(401);
    expect(
      response.headers.get('etag'),
      'an etag would mean this came from upstream, so the request was not anonymous',
    ).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('the gate\'s sign-in redirect is not storable either', async ({ baseURL }) => {
    // Same gate, the page half. Its `next` parameter carries the path the
    // parent asked for, which can name a child.
    const response = await rawGet(baseURL, '/home');

    expect(response.status, 'a 200 would mean the request carried a session').toBe(307);
    expect(response.headers.get('location')).toContain('/auth/sign-in');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('no response advertises the framework', async ({ request }) => {
    const assetPath = await anyStaticAssetPath(request);

    for (const path of ['/auth/sign-in', assetPath]) {
      const headers = await headersFor(request, path);
      expect(headers['x-powered-by'], `x-powered-by on ${path}`).toBeUndefined();
    }
  });
});

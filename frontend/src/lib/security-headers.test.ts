import { describe, expect, it, vi } from 'vitest';
import { noStoreHeaders, securityHeaders } from './security-headers';

/**
 * The frontend's security-header baseline.
 *
 * This layer exists because the headers are data, not behaviour: `next.config.ts`
 * only hands the list to Next, and nothing else in the repo can observe a typo
 * in a directive name. A misspelled `frame-ancestor` is not a syntax error --
 * browsers drop unknown directives silently -- so the policy would still parse,
 * still look right in a curl, and still be wide open to framing. The e2e suite
 * proves the headers ARRIVE; these tests prove they say what we meant.
 */

/** `"a 'self'; b none"` -> `{ a: ["'self'"], b: ['none'] }`. */
function parseCsp(value: string): Record<string, string[]> {
  const directives: Record<string, string[]> = {};
  for (const part of value.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives[name] = sources;
  }
  return directives;
}

function headerValue(key: string): string {
  const match = securityHeaders.find((h) => h.key.toLowerCase() === key.toLowerCase());
  if (!match) throw new Error(`no ${key} header in the baseline`);
  return match.value;
}

const csp = parseCsp(headerValue('Content-Security-Policy'));

describe('securityHeaders', () => {
  it('sends each header the backend already sends, so the two origins agree', () => {
    // helmet() at backend/src/main.ts:17 gives mashov-api.mitya.dev all of
    // these. The frontend shipping none of them is the actual finding behind
    // this change; listing them by name is what stops one quietly going away
    // again.
    const keys = securityHeaders.map((h) => h.key.toLowerCase());

    expect(keys).toContain('content-security-policy');
    expect(keys).toContain('strict-transport-security');
    expect(keys).toContain('x-content-type-options');
    expect(keys).toContain('x-frame-options');
    expect(keys).toContain('referrer-policy');
    expect(keys).toContain('cross-origin-opener-policy');
    expect(keys).toContain('cross-origin-resource-policy');
    expect(keys).toContain('permissions-policy');
  });

  it('names each header exactly once', () => {
    // Next merges nothing here -- it emits the list as given, so a duplicate
    // key arrives as two header lines. Two CSP lines are intersected by the
    // browser, which turns a careless copy-paste into a policy nobody wrote.
    const keys = securityHeaders.map((h) => h.key.toLowerCase());

    expect(keys).toHaveLength(new Set(keys).size);
  });

  it('allows blob: everywhere the attachment preview points a tag at bytes', () => {
    // THE regression this file exists to catch. AttachmentPreview renders
    // `<img src={blob:}>` for images (:142) and `<iframe src={blob:}>` for PDFs
    // (:155); a `default-src 'self'` with no blob: in these two directives
    // kills both previews silently -- no error, just an empty box. The
    // component carries its own note saying so; this is that note, enforced.
    expect(csp['img-src']).toContain('blob:');
    expect(csp['frame-src']).toContain('blob:');
    // And reading one back. The app does not fetch its own object URLs, but
    // attachments.spec.ts does, to prove a PDF blob carries the resolved
    // content type -- Chromium shows a blank frame for application/octet-stream
    // rather than opening its viewer. Same-origin and unreadable by anyone
    // else, so this grants no egress.
    expect(csp['connect-src']).toContain('blob:');
  });

  it('allows data: images, which is how a docx renders its embedded pictures', () => {
    // DocxPreview.tsx:156 inlines embedded images as data: URLs rather than
    // blob: ones. Same failure mode, different scheme.
    expect(csp['img-src']).toContain('data:');
  });

  it('keeps the plugin and framing sinks shut', () => {
    // `object-src 'none'` is safe only because the preview switch is a closed
    // allowlist that deliberately has no <object>/<embed> arm (lib/mime.ts):
    // a blob: URL in one of those inherits this document's origin, which turns
    // a script-bearing SVG into stored XSS with the session cookie attached.
    // `frame-ancestors 'none'` is the clickjacking control that X-Frame-Options
    // only approximates.
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
  });

  it('pins the directives that bound where injected markup can send a parent', () => {
    // These three cost nothing -- the app posts only to itself and sets no
    // <base> -- and they are what stops an injection that does land from
    // reaching anywhere useful.
    expect(csp['base-uri']).toEqual(["'self'"]);
    expect(csp['form-action']).toEqual(["'self'"]);
  });

  it('falls back to nothing, so a directive nobody enumerated fetches nothing', () => {
    // `default-src 'self'` is a fallback that quietly permits whatever fetch
    // directive the policy forgets to name. Every directive this app uses is
    // enumerated above, so the fallback has no legitimate work left to do --
    // which makes `'none'` free, and makes the next unenumerated sink (a
    // `<video>`, a prefetch, a future `fenced-frame-src`) fail loudly instead
    // of inheriting `'self'`.
    expect(csp['default-src']).toEqual(["'none'"]);
  });

  it('states media-src rather than implying it, because this app has no media', () => {
    // `media-src` was the only fetch directive falling back to `default-src`.
    // grep finds no `<video>`, `<audio>` or `new Audio` anywhere in
    // frontend/src, so the effective policy was already "no media" -- said by
    // omission. Said out loud it survives someone widening `default-src` back.
    expect(csp['media-src']).toEqual(["'none'"]);
  });

  it('allowlists analytics on exactly the directives it needs, and no others', () => {
    // layout.tsx mounts <GoogleAnalytics> behind NEXT_PUBLIC_GA_MEASUREMENT_ID.
    // gtag.js is fetched from googletagmanager and beacons to
    // google-analytics; region1 is the EU collection endpoint it actually
    // picks for Israeli traffic. Nothing else is third-party, so nothing else
    // is listed.
    expect(csp['script-src']).toContain('https://*.googletagmanager.com');
    expect(csp['connect-src']).toContain('https://*.google-analytics.com');

    // "and no others": the allowlist is scoped to the directives that carry
    // the traffic. Anything third-party on default-src or frame-src would
    // widen far more than analytics needs.
    for (const directive of ['default-src', 'frame-src', 'form-action', 'base-uri']) {
      expect(csp[directive].filter((source) => source.startsWith('https://'))).toEqual([]);
    }
  });

  it('still carries unsafe-inline on script-src, which is the known debt', () => {
    // Not an oversight and not an endorsement: /auth/sign-in is prerendered and
    // its HTML carries per-build `self.__next_f.push(...)` streaming scripts, so
    // hashes are unmaintainable and a nonce needs middleware on every page --
    // which costs the prerender. ADR-0049 records the trade. This assertion is
    // here so that removing the debt is a deliberate edit to a test that
    // explains it, not a surprise.
    expect(csp['script-src']).toContain("'unsafe-inline'");
  });

  it('matches the backend on HSTS, without committing the apex to preload', () => {
    // Same max-age and includeSubDomains as helmet's default. `preload` is
    // deliberately absent: submitting mitya.dev to the preload list binds every
    // subdomain in the zone, two of which are not even proxied.
    const hsts = headerValue('Strict-Transport-Security');

    expect(hsts).toBe('max-age=31536000; includeSubDomains');
    expect(hsts).not.toContain('preload');
  });

  it('denies framing on the legacy header too, for engines that predate CSP3', () => {
    expect(headerValue('X-Frame-Options')).toBe('DENY');
    expect(headerValue('X-Content-Type-Options')).toBe('nosniff');
  });

  it('sends no referrer at all, so a ?next= path never rides out to a school site', () => {
    // Mirrors the backend, and is stricter than the scan suggested. It matters
    // here specifically: the sign-in URL carries the path the parent was
    // reaching for, and school links open web.mashov.info and t.me.
    expect(headerValue('Referrer-Policy')).toBe('no-referrer');
  });

  it('denies the device permissions this app never asks for', () => {
    const permissions = headerValue('Permissions-Policy');

    for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
      expect(permissions).toContain(`${feature}=()`);
    }
  });

  it('writes every CSP directive in a form a browser will actually parse', () => {
    // An empty segment from a stray `;;` or a trailing separator, and a
    // directive whose name carries a capital or an underscore, are both
    // silently dropped rather than rejected.
    const raw = headerValue('Content-Security-Policy');

    expect(raw).not.toMatch(/;\s*;/);
    expect(raw.trim()).not.toMatch(/;$/);
    for (const name of Object.keys(csp)) {
      expect(name).toMatch(/^[a-z][a-z0-9-]*$/);
    }
  });

  it('does not upgrade insecure requests, which would break every non-HTTPS origin', () => {
    // Measured, the expensive way: with `upgrade-insecure-requests` in the
    // policy, 304 of 377 e2e tests failed. The directive rewrites subresources
    // AND fetches to https://, and browsers exempt only `localhost`. The
    // docker-compose stack serves on `http://frontend:3000` -- plain HTTP and
    // not localhost -- so every API call went to a port with no TLS listener,
    // the shell rendered, and no data ever loaded.
    //
    // It would buy nothing in return: every subresource here is a same-origin
    // relative URL or an explicit https:// analytics host, and HSTS already
    // pins the document to HTTPS in production.
    expect(csp).not.toHaveProperty('upgrade-insecure-requests');
  });

  it('keeps every directive scheme-agnostic, so one policy fits every environment', () => {
    // The lesson from the directive above, generalised. A policy that names
    // `https://` for its own origin, or upgrades to it, ships a different app
    // in docker-compose than in production -- which is exactly the class of bug
    // that cost a full e2e run. Third-party hosts are a different matter: they
    // are genuinely HTTPS-only, so they stay fully qualified.
    const ownOriginSources = Object.values(csp)
      .flat()
      .filter((source) => !source.startsWith('https://'));

    for (const source of ownOriginSources) {
      expect(source).not.toMatch(/^http:/);
    }
  });

  it('allows no eval in the policy this app ships', () => {
    // Production and every test run. The dev exception below is the whole
    // reason this assertion has to be explicit.
    expect(csp['script-src']).not.toContain("'unsafe-eval'");
  });

  it("allows eval under `next dev`, which cannot execute a single module without it", async () => {
    // Measured: webpack's dev build sets `devtool: 'eval-source-map'` and emits
    // every client module as `eval(__webpack_require__.ts(…))` --
    // `/_next/static/chunks/app/layout.js` served by `next dev` on this branch
    // contains 48 of them. Without `'unsafe-eval'` the SSR shell paints and
    // nothing hydrates: no data, no HMR. That is the documented
    // `npm --prefix frontend run dev`, and `docker-compose.override.yml:27`
    // runs the same command, so it is also "hot reload works in Docker".
    //
    // This does NOT repeat the upgrade-insecure-requests mistake. That one made
    // PRODUCTION differ from what the e2e suite exercised. This keys off
    // `development` only, and nothing ships or is tested in that mode: e2e runs
    // against a production build, and so does production.
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'development');
    try {
      const dev = await import('./security-headers');
      const devCsp = parseCsp(
        dev.securityHeaders.find((h) => h.key === 'Content-Security-Policy')!.value,
      );
      expect(devCsp['script-src']).toContain("'unsafe-eval'");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('allowlists analytics by wildcard, because Google picks the host, not us', () => {
    // GA4 chooses a collection host per data stream and region and has changed
    // it before. Pinning `region1` makes a Google-side move a silent
    // undercount: the beacon is refused, the console logs a violation nobody
    // reads, and the UI is unaffected. These are Google's own documented CSP
    // entries for GA4.
    expect(csp['connect-src']).toContain('https://*.google-analytics.com');
    expect(csp['connect-src']).toContain('https://*.analytics.google.com');
    expect(csp['connect-src']).toContain('https://*.googletagmanager.com');
    expect(csp['img-src']).toContain('https://*.google-analytics.com');
  });

  it('allows data: fonts, which is how a docx carries an embedded typeface', () => {
    // DocxPreview passes `useBase64URL: true` and does not set `ignoreFonts`,
    // so docx-preview emits `@font-face { src: url(data:…) }` for any file a
    // school saved with Word's "embed fonts". `font-src 'self'` refuses it and
    // the document silently re-flows in a fallback face -- in exactly the
    // preview path this change promised not to break.
    expect(csp['font-src']).toContain('data:');
  });
});

/**
 * …and the wiring that puts them on the wire.
 *
 * A perfectly correct list that `next.config.ts` never hands to Next protects
 * nothing, and that failure is invisible in the module's own tests. Covered
 * here, next to the list, the way `app/globals.test.ts` covers globals.css and
 * the tailwind config that interacts with it.
 *
 * The e2e suite proves the headers reach a real response; this proves the
 * config asks for them at all, deterministically and in under a second.
 */
describe('next.config.ts', () => {
  it('serves the baseline on every path', async () => {
    const { default: nextConfig } = await import('../../next.config');

    expect(nextConfig.headers).toBeTypeOf('function');
    const rules = await nextConfig.headers!();

    // `/:path*` and not `/(.*)`: Next's own documented form, and it matches the
    // bare `/` too.
    const baseline = rules.find((rule) => rule.source === '/:path*');
    expect(baseline, 'no rule matching every path').toBeDefined();
    expect(baseline!.headers).toEqual(securityHeaders.map((h) => ({ ...h })));
  });

  it('keeps no-store in its own narrow rule, away from the immutable assets', () => {
    // THE WHOLE POINT OF TWO LISTS. The baseline rule is applied at `/:path*`,
    // which includes `/_next/static/**` -- content-hashed chunks whose
    // `public, max-age=31536000, immutable` lifetime is why the filenames carry
    // a hash at all. A `Cache-Control: no-store` added to `securityHeaders`
    // would land on every one of them and make the browser refetch the entire
    // bundle on each navigation, with nothing failing to say so. This test is
    // the tripwire for someone merging the two lists for tidiness.
    const keys = securityHeaders.map((h) => h.key.toLowerCase());

    expect(keys).not.toContain('cache-control');
    expect(noStoreHeaders.map((h) => h.key)).toEqual(['Cache-Control']);
  });

  it('sends no-store, not the weaker tokens, on the routes that carry credentials', async () => {
    // `no-cache` permits STORAGE and only forces revalidation, so the bytes
    // still reach the disk; `private` bars shared caches and says nothing about
    // the browser's own. On a shared device only `no-store` is the answer.
    const { default: nextConfig } = await import('../../next.config');
    const rules = await nextConfig.headers!();

    const authRule = rules.find((rule) => rule.source === '/auth/:path*');
    expect(authRule, 'no rule covering /auth/**').toBeDefined();
    expect(authRule!.headers).toEqual([{ key: 'Cache-Control', value: 'no-store' }]);
  });

  it('covers every page that takes a credential, not just the /auth segment', () => {
    // The criterion in `noStoreHeaders` is "handles a credential, a token or a
    // code". `/more/schools/new` collects a Mashov username and password for a
    // second school and does not share the `/auth` prefix, so it needs its own
    // entry -- a criterion stated in a comment and then not applied is worse
    // than a narrower one honestly described. This test is what keeps the two
    // in step.
    const credentialPages = [
      '/auth/sign-in',
      '/auth/complete-setup',
      '/auth/forgot-password',
      '/auth/reset-password',
      '/auth/mfa',
      '/auth/syncing',
      '/more/schools/new',
    ];

    // `/auth/:path*` compiles to a regex that also matches bare `/auth`; these
    // are checked by the prefix the rules actually declare.
    const sources = ['/auth/:path*', '/more/schools/new'];
    for (const page of credentialPages) {
      const covered = sources.some((source) =>
        source.endsWith('/:path*') ? page.startsWith(source.slice(0, -'/:path*'.length)) : page === source,
      );
      expect(covered, `${page} is not covered by a no-store rule`).toBe(true);
    }
  });

  it('scopes that rule to /auth, so it cannot reach a static asset', async () => {
    // A regression here is silent in both directions: too wide and every asset
    // stops being cached, too narrow and a reset-password URL with a token in
    // it gets written to disk.
    const { default: nextConfig } = await import('../../next.config');
    const rules = await nextConfig.headers!();

    const noStoreRules = rules.filter((rule) =>
      rule.headers.some((h) => h.key.toLowerCase() === 'cache-control'),
    );

    expect(noStoreRules.map((rule) => rule.source)).toEqual([
      '/auth/:path*',
      '/more/schools/new',
    ]);
    // The point of the assertion: neither of them is the catch-all.
    expect(noStoreRules.map((rule) => rule.source)).not.toContain('/:path*');
  });

  it('stops advertising the framework in every response', async () => {
    // `x-powered-by: Next.js` tells a scanner which CVE list to try first. It
    // is on by default, so this is an explicit opt-out, not a default worth
    // trusting.
    const { default: nextConfig } = await import('../../next.config');

    expect(nextConfig.poweredByHeader).toBe(false);
  });
});

/**
 * The frontend's security-header baseline.
 *
 * Kept here rather than inline in `next.config.ts` for two reasons: the list is
 * data worth unit-testing (see `security-headers.test.ts` -- a misspelled
 * directive is dropped by browsers silently, not rejected), and the config file
 * already imports a sibling (`./package.json`), so a relative import from it is
 * established practice rather than a new pattern.
 *
 * WHY HERE AND NOT CLOUDFLARE. A transform rule on the zone would apply to the
 * live site only: no docker-compose, no e2e, no review, no history. These
 * headers ship with the code that depends on them. HSTS in particular must NOT
 * move to the zone toggle -- mitya.dev holds 15+ subdomains, two of them
 * unproxied, and a zone-wide `includeSubDomains` sent from the proxied apex
 * would reach all of them.
 *
 * WHAT THIS DOES NOT COVER. Next applies `headers()` to responses it renders,
 * not to redirects produced by `middleware.ts`. An unauthenticated request to a
 * gated path answers 302 to `/auth/sign-in?next=…` with none of these headers,
 * and the 200 it lands on carries all of them. That is acceptable -- a redirect
 * has no document for a policy to govern -- but it is also why an anonymous
 * scanner reports this app as having "no real 404": every path redirects.
 */

/**
 * `script-src` keeps `'unsafe-inline'`, deliberately.
 *
 * `/auth/sign-in` is prerendered (`x-nextjs-prerender: 1`) and its HTML carries
 * seven inline `self.__next_f.push(...)` streaming scripts whose content
 * changes per build, plus the theme bootstrap in `layout.tsx` that has to run
 * before paint to avoid a flash. Hashes are therefore unmaintainable, and a
 * nonce has to come from middleware -- which makes every page dynamic and costs
 * the prerender. The directives that actually contain an injection
 * (`frame-ancestors`, `object-src`, `base-uri`, `form-action`, and a scoped
 * `default-src`/`connect-src`) cost nothing and ship now. See ADR-0049.
 */
const CSP_DIRECTIVES: Record<string, readonly string[]> = {
  'default-src': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'frame-ancestors': ["'none'"],
  'form-action': ["'self'"],
  'script-src': ["'self'", "'unsafe-inline'", 'https://www.googletagmanager.com'],
  'style-src': ["'self'", "'unsafe-inline'"],
  // `blob:` and `data:` are load-bearing, not boilerplate: AttachmentPreview
  // renders image previews as `<img src={blob:}>`, and DocxPreview inlines a
  // docx's embedded pictures as `data:` URLs. Drop either and the preview goes
  // blank with nothing in the console to explain it.
  'img-src': ["'self'", 'data:', 'blob:', 'https://www.google-analytics.com'],
  'font-src': ["'self'"],
  'connect-src': [
    "'self'",
    // Reading back a blob this page itself created. The app does not do this
    // today -- it assigns object URLs to `src` and never fetches one -- but
    // `attachments.spec.ts` does, to prove that a PDF blob carries the
    // *resolved* content type rather than `application/octet-stream`, which is
    // the difference between Chromium opening its PDF viewer and showing a
    // blank frame. Without this the CSP silently removed the suite's ability to
    // check that.
    //
    // It grants nothing an attacker could use: a `blob:` URL is same-origin and
    // only readable by the document that created it, so this permits no network
    // egress and no cross-origin read. `connect-src` still names every real
    // destination explicitly.
    'blob:',
    'https://www.google-analytics.com',
    'https://region1.google-analytics.com',
    'https://www.googletagmanager.com',
  ],
  // The PDF arm of the preview is `<iframe src={blob:}>`.
  'frame-src': ["'self'", 'blob:'],
  'worker-src': ["'self'", 'blob:'],
  'manifest-src': ["'self'"],
  // NO `upgrade-insecure-requests`, and this is not an oversight -- it was
  // measured. The directive rewrites every subresource and fetch to https://,
  // and browsers exempt only `localhost` from that. Production is served over
  // HTTPS behind Cloudflare, so it has nothing to upgrade there; but the
  // docker-compose stack answers on `http://frontend:3000`, a plain-HTTP origin
  // that is NOT localhost, so every same-origin API call was rewritten to a
  // port with no TLS listener. The shell rendered and no data ever arrived:
  // 304 of 377 e2e tests failed, every one of them a test that drives a
  // browser, while the header assertions passed because `request.get()` ignores
  // CSP.
  //
  // It buys nothing here in exchange: every subresource in this app is either
  // a same-origin relative URL or an explicit https:// analytics host, so there
  // is no http:// reference for it to upgrade, and HSTS already pins the
  // document itself to HTTPS in production.
};

/** Serialised so that no directive can pick up a stray or trailing `;`. */
const contentSecurityPolicy = Object.entries(CSP_DIRECTIVES)
  .map(([directive, sources]) => [directive, ...sources].join(' '))
  .join('; ');

export interface SecurityHeader {
  key: string;
  value: string;
}

export const securityHeaders: readonly SecurityHeader[] = [
  { key: 'Content-Security-Policy', value: contentSecurityPolicy },
  // Matches helmet's default on the backend. No `preload`: that is an
  // apex-level commitment for all of mitya.dev, not this app's to make.
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Redundant with `frame-ancestors 'none'` above, for engines that predate
  // CSP level 3.
  { key: 'X-Frame-Options', value: 'DENY' },
  // Mirrors the backend, and stricter than the scan asked for: the sign-in URL
  // carries `?next=<path the parent wanted>`, and the school-links and Telegram
  // surfaces both open third-party sites. (The one component allowed to name
  // the Mashov host is CaptchaEscapeHatch; a test in
  // app/auth/sign-in/SignInPageClient.test.tsx scans this whole tree for that
  // string, so do not write it here.)
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  // Cross-Origin-Embedder-Policy is deliberately absent: nothing here needs
  // cross-origin isolation (no SharedArrayBuffer, no threaded wasm), so
  // `require-corp` would buy nothing and break every future third-party
  // subresource. See docs/ops/scan-findings-2026-12.md.
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
];

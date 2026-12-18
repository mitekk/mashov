/**
 * The frontend's security-header baseline.
 *
 * Kept here rather than inline in `next.config.ts` for two reasons: the list is
 * data worth unit-testing (see `security-headers.test.ts` -- a misspelled
 * directive is dropped by browsers silently, not rejected), and the config file
 * already imports a sibling (`./package.json`), so a relative import from it is
 * established practice rather than a new pattern. `middleware.ts` imports
 * `cspFor` from here for the same reason: one module owns the policy, whichever
 * layer puts it on the wire.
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
 * `script-src` carries a PER-REQUEST NONCE, and no `'unsafe-inline'`.
 *
 * ADR-0049 shipped `'unsafe-inline'` on the premise that "nothing in the app
 * renders user-authored HTML" and that `dangerouslySetInnerHTML` "appears
 * twice, both with content this repo generates". `git grep` at `dc583d1` finds
 * FIVE, and three of them parse school-authored HTML arriving from Mashov
 * through DOMPurify: `ui/RichTextContent.tsx:38` and `:81` (fed by
 * `lib/richText.ts:82`), and `conversation/MessageBubble.tsx:81` (mail bodies,
 * sanitized at :24). A fourth path is not in that grep but inherits this same
 * policy: `lib/blob-actions.ts:122` builds a same-origin, deliberately
 * unsandboxed `srcdoc` print frame. All four predate the CSP. The premise was
 * false when it was written.
 *
 * WHY THAT CHANGES THE ANSWER. HTML assigned through `innerHTML` never executes
 * a `<script>` -- the HTML spec forbids it -- so the realistic payload out of a
 * sanitizer bypass is an inline event handler (`<img onerror=…>`) or a
 * `javascript:` URL. Those are exactly and only what `'unsafe-inline'`
 * re-enables, and a nonce cannot whitelist them: nonces apply to script
 * ELEMENTS, never to attributes. So this directive is not "protection for a
 * page with no user content on it" -- it is the control between a DOMPurify
 * bypass and a parent's session cookie on /inbox.
 *
 * WHY A NONCE IS VIABLE AND HASHES ARE NOT. Verified against the installed
 * 15.5.29, not assumed: `next/dist/server/app-render/app-render.js:109` reads
 * the `content-security-policy` REQUEST header and extracts the nonce via
 * `get-script-nonce-from-header.js` (`script-src` first, `default-src` as
 * fallback), then stamps it on every script it injects -- the bootstrap and the
 * per-build `self.__next_f.push(...)` flight chunks included. `middleware.ts`
 * sets that request header; this function builds its value.
 *
 * WHAT IT COSTS. Reading `headers()` in the root layout opts every page route
 * out of static generation. `/auth/sign-in` loses `x-nextjs-cache: HIT`; it is
 * already `cf-cache-status: DYNAMIC` and `no-store`, so only Next's own
 * full-route cache goes, not anything at the edge. `/sitemap.xml` and
 * `/opengraph-image` do not use the root layout and keep their prerender. See
 * ADR-0051, which supersedes ADR-0049 on this directive.
 */
/**
 * `next dev` cannot execute a single client module without `'unsafe-eval'`.
 *
 * Webpack's development build sets `devtool: 'eval-source-map'` and emits every
 * module as `eval(__webpack_require__.ts(…))` -- 48 of them in
 * `/_next/static/chunks/app/layout.js` alone. Under a policy without it the SSR
 * shell paints and nothing hydrates: no data, no HMR, and an `EvalError` per
 * module that most people will not connect to a header. That breaks
 * `npm --prefix frontend run dev` and, because
 * `docker-compose.override.yml:27` runs the same command, "hot reload works in
 * Docker" too.
 *
 * KEYED ON `development`, NOT ON `!== 'production'`, so that a test run (where
 * NODE_ENV is `test`) sees the policy production ships. This is deliberately
 * NOT the mistake `upgrade-insecure-requests` was: that directive made
 * PRODUCTION behave differently from everything the suite exercised. Nothing is
 * shipped or tested in development mode -- the e2e suite runs against a
 * production build, and so does production.
 */
const isDevServer = process.env.NODE_ENV === 'development';

/**
 * The whole policy for one request, in the order it is serialised.
 *
 * A function rather than a constant because exactly one directive is not
 * constant: `script-src` carries that request's nonce. Everything else is
 * fixed, and `script-src` stays in the position it has always held so that a
 * diff of the emitted header reads as one changed directive.
 */
const cspDirectives = (nonce: string): Record<string, readonly string[]> => ({
  // `'none'`, not `'self'`. `default-src` is a FALLBACK: it answers for every
  // fetch directive the policy does not name, which makes `'self'` a standing
  // permission for whatever sink nobody thought of. Every directive this app
  // uses is enumerated below, so the fallback has no legitimate work left --
  // `'none'` costs nothing today and turns the next unenumerated sink into a
  // loud console violation instead of a silent inheritance.
  'default-src': ["'none'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'frame-ancestors': ["'none'"],
  'form-action': ["'self'"],
  // KEEP THIS THE ONLY `script-src`-PREFIXED KEY, and keep it first among any
  // that are added. Next's extractor does
  // `directives.find(dir => dir.startsWith('script-src'))`, so a
  // `script-src-elem` or `script-src-attr` inserted ABOVE this line would be
  // read in its place, no nonce would be found, and every script Next injects
  // would lose the attribute -- a blank page whose only symptom is console
  // violations. That is the likely next step toward `'strict-dynamic'`, so it
  // is written down here rather than discovered then.
  'script-src': [
    "'self'",
    // The form `get-script-nonce-from-header.js` matches:
    // /^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/. Written any other way it is
    // silently not found, and Next then injects its bootstrap and flight chunks
    // with no nonce at all.
    `'nonce-${nonce}'`,
    ...(isDevServer ? ["'unsafe-eval'"] : []),
    'https://*.googletagmanager.com',
  ],
  'style-src': ["'self'", "'unsafe-inline'"],
  // `blob:` and `data:` are load-bearing, not boilerplate: AttachmentPreview
  // renders image previews as `<img src={blob:}>`, and DocxPreview inlines a
  // docx's embedded pictures as `data:` URLs. Drop either and the preview goes
  // blank with nothing in the console to explain it.
  'img-src': ["'self'", 'data:', 'blob:', 'https://*.google-analytics.com'],
  // `data:` is not decoration: DocxPreview passes `useBase64URL: true` and
  // leaves `ignoreFonts` off, so docx-preview emits
  // `@font-face { src: url(data:…) }` for any file a school saved with Word's
  // "embed fonts in the file". Without it the document silently re-flows in a
  // fallback face -- a console violation and nothing else. The app's own
  // typeface is same-origin woff2 and needs only `'self'`.
  'font-src': ["'self'", 'data:'],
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
    // WILDCARDS, because Google picks the collection host, not us. GA4 resolves
    // `/g/collect` to a per-stream, per-region host and has changed it before;
    // pinning `region1` turns a Google-side move into a silent undercount --
    // the beacon is refused, a console violation nobody reads is logged, and
    // the UI is unaffected. These are Google's own documented GA4 entries.
    'https://*.google-analytics.com',
    'https://*.analytics.google.com',
    'https://*.googletagmanager.com',
  ],
  // The PDF arm of the preview is `<iframe src={blob:}>`.
  'frame-src': ["'self'", 'blob:'],
  'worker-src': ["'self'", 'blob:'],
  'manifest-src': ["'self'"],
  // The one directive that used to fall back to `default-src`, now that the
  // fallback is `'none'`. Stated rather than implied: `grep` finds no
  // `<video>`, `<audio>` or `new Audio` in `frontend/src`, so the effective
  // policy is unchanged -- but a future `default-src 'self'` would silently
  // re-open media, and this line is what stops that from being invisible.
  'media-src': ["'none'"],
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
});

/**
 * The serialised policy for one request.
 *
 * `'strict-dynamic'` is deliberately NOT in it. It would make browsers ignore
 * `'self'` and the googletagmanager host entirely -- a larger change than this
 * one, with a different failure mode (gtag.js refused in production only) --
 * and the flight chunks do not need it: Next nonces them directly.
 */
export function cspFor({ nonce }: { nonce: string }): string {
  // Serialised so that no directive can pick up a stray or trailing `;`.
  return Object.entries(cspDirectives(nonce))
    .map(([directive, sources]) => [directive, ...sources].join(' '))
    .join('; ');
}

export interface SecurityHeader {
  key: string;
  value: string;
}

/**
 * The seven headers that are the same on every response, Content-Security-Policy
 * excluded.
 *
 * The CSP left this list when it gained a nonce: `next.config.ts`'s `headers()`
 * is evaluated once at build time and cannot produce a per-request value, and a
 * static policy sent ALONGSIDE the middleware's one would be intersected with
 * it by the browser -- a policy with no nonce in it, which is to say nothing
 * inline runs. `middleware.ts` is the only sender now.
 *
 * The cost is `/_next/static/**`, which `config.matcher` excludes from
 * middleware: those responses carry these seven and no CSP. That is the right
 * place to lose it. A CSP governs the document that loads a script; it has no
 * effect on the script file's own response.
 */
export const securityHeaders: readonly SecurityHeader[] = [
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

/**
 * `no-store`, for the auth routes only.
 *
 * WHY A SEPARATE EXPORT AND A SEPARATE RULE. `securityHeaders` above is applied
 * at `/:path*`, which deliberately includes `/_next/static/**` -- hashed,
 * immutable assets whose year-long cache lifetime is the whole point of
 * content-hashed filenames. Adding `no-store` to that list would send it on
 * every asset too and make the browser re-download the entire bundle on every
 * navigation. These two lists must therefore stay two lists with two sources.
 *
 * WHY THESE ROUTES. The criterion is "handles a credential, a token or a code",
 * and it is meant literally. All six of `/auth/**` qualify -- sign-in,
 * complete-setup, forgot-password, reset-password, mfa and syncing -- and so
 * does `/more/schools/new`, which collects a Mashov username and password for a
 * second school (`AddSchoolPageClient.tsx:32-33`, `type="password"` at :209).
 * It is listed separately because it does not share their path segment; a
 * criterion stated here and then not applied would be worse than a narrower one
 * honestly described.
 *
 * A scan flagged `/auth/sign-in` specifically. That page's own HTML is a blank
 * form, so the finding as reported is thin -- and the same is true of
 * add-school, which is a client component. The routes that carry a reset token
 * in the URL are the ones that are not thin. A blanket rule over the `/auth`
 * segment costs nothing and cannot be defeated by someone adding a seventh
 * route under it.
 *
 * WHY THIS WORKS IN PRODUCTION, WHICH IS WIDELY CLAIMED OTHERWISE. The
 * often-repeated rule -- and Next's own older docs -- say a `Cache-Control` set
 * in `next.config` is overwritten for App Router pages. In the installed
 * 15.5.29 it is not: `node_modules/next/dist/server/send-payload.js:59` reads
 *
 *     // If cache control is already set on the response we don't
 *     // override it to allow users to customize it via next.config
 *     if (cacheControl && !res.getHeader('Cache-Control')) {
 *
 * and `base-server.js:1041` routes App Router renders through that same
 * `sendRenderResult`. Reading the source is not the same as measuring it,
 * though -- `upgrade-insecure-requests` also looked right on paper -- so
 * `tests/e2e/security-headers.spec.ts` asserts the value on the wire, against a
 * real production build in the container. If a future Next drops that guard,
 * that test fails and the fallback is `middleware.ts`, which already runs on
 * `/auth/**` and returns `NextResponse.next()` there.
 */
export const noStoreHeaders: readonly SecurityHeader[] = [
  // `no-store` alone, not the `no-cache, no-store, must-revalidate` cargo cult:
  // `no-store` already forbids writing the response down anywhere, which makes
  // the other two unreachable. `private` would be weaker, not additive -- it
  // bars shared caches and says nothing about the browser's own disk.
  { key: 'Cache-Control', value: 'no-store' },
];

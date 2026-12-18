import type { NextConfig } from 'next';
import { version as packageVersion } from './package.json';
import { noStoreHeaders, securityHeaders } from './src/lib/security-headers';

/**
 * Which build the parent is running, inlined into the bundle.
 *
 * Derived here rather than configured, so a stack needs no env var to report
 * something: `APP_VERSION` when it is set -- how CI or ops stamp a tag or a
 * git sha onto a deployment -- and this package's own version otherwise.
 * `||`, not `??`: the Dockerfile declares APP_VERSION as a build ARG, so it is
 * always PRESENT at build time and arrives as '' when nobody set it.
 *
 * Worth knowing: frontend/package.json's version has not moved since the file
 * was created, so the fallback alone cannot tell two builds apart. It is a
 * floor, not a release process.
 */
const appVersion = process.env.APP_VERSION?.trim() || packageVersion;

const nextConfig: NextConfig = {
  output: 'standalone',
  // Inlined at build time, for client and server components alike.
  env: { NEXT_PUBLIC_APP_VERSION: appVersion },
  // `x-powered-by: Next.js` hands a scanner the framework to look up CVEs for
  // and tells it nothing this app needs it to know. On by default.
  poweredByHeader: false,
  images: {
    // AVIF first, WebP fallback. Order matters: Next picks the first entry the
    // request's Accept header allows.
    formats: ['image/avif', 'image/webp'],
    // One year. There is no CDN in front of this app, so every cache miss is a
    // full re-encode on the app container's own CPU.
    minimumCacheTTL: 31536000,
  },
  /**
   * The security-header baseline, on every response this app renders.
   *
   * `/:path*` covers the bare `/` as well as every nested path, static assets
   * under `/_next/**` included. See `src/lib/security-headers.ts` for what each
   * header is for and, more importantly, for the two `blob:` sources the
   * attachment preview cannot render without.
   *
   * CONTENT-SECURITY-POLICY IS NOT IN THIS LIST, and must not be added back.
   * It carries a per-request nonce now, so `middleware.ts` is its only sender;
   * `headers()` is evaluated once at build time and cannot produce one. A
   * static policy sent alongside the middleware's would be INTERSECTED with it
   * by the browser -- a directive set containing no nonce, which is to say
   * nothing inline runs and nothing hydrates. See ADR-0051.
   *
   * Two things this does NOT reach, both deliberate:
   *  - Redirects from `middleware.ts`. An anonymous request to a gated path is
   *    answered 307 before it becomes a page, so it carries none of these; the
   *    `/auth/sign-in` it lands on carries all of them. A redirect has no
   *    document for a policy to govern. (The CSP is the exception, since
   *    middleware sets that one on every response it returns itself.)
   *  - The upstream's own headers on `/api/v1/**`. That route handler copies
   *    the backend response's headers wholesale, and the backend runs helmet,
   *    so those paths were already covered and may answer with two values for a
   *    few of these. Not for the CSP, though: `send-response.js` appends a
   *    route-handler header only when the name allows multiple values or is
   *    absent, so helmet's upstream policy is dropped and the middleware's
   *    stricter one is what ships. Harmless either way -- a CSP governs a
   *    document, and nothing renders an API response as one.
   */
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders.map((h) => ({ ...h })) },
      // A SECOND rule, never an addition to the first. `securityHeaders` is
      // applied at `/:path*` -- static assets included -- so putting
      // `Cache-Control: no-store` in that list would strip the immutable
      // lifetime off every hashed chunk under `/_next/static/**` and make the
      // browser refetch the whole bundle on each navigation. Narrow source,
      // separate list. See `noStoreHeaders` for the criterion these match.
      { source: '/auth/:path*', headers: noStoreHeaders.map((h) => ({ ...h })) },
      // Not under `/auth`, but it collects a Mashov username and password for a
      // second school, which is the same criterion. Listed rather than folded
      // into a looser pattern: `/more/:path*` would cover the settings and
      // school-links pages too, which hold no credential and are the app's most
      // navigated-to surfaces.
      { source: '/more/schools/new', headers: noStoreHeaders.map((h) => ({ ...h })) },
    ];
  },
};

export default nextConfig;

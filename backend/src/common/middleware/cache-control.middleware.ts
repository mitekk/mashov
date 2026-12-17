import type { NextFunction, Request, Response } from 'express';

/**
 * `Cache-Control: no-store` on every response this API sends.
 *
 * THE FINDING. A scan reported `/auth/sign-in` as a "sensitive page that is
 * cacheable". That page is a blank form and recovering it from a cache leaks
 * nothing -- but the same question asked of the surfaces a scanner cannot
 * authenticate to reach had a much worse answer:
 *
 *     curl -sSD - -o /dev/null https://mashov-api.mitya.dev/api/v1/auth/schools
 *     → etag: W/"54889-…"     ← present
 *     → cache-control:         ← ABSENT
 *
 * `helmet()` sets no `Cache-Control`, and nothing else here did either. A
 * response carrying a validator and no freshness directive is *storable*: the
 * browser is free to write it to disk and reuse it. Every authenticated
 * endpoint answered that way, so a child's grades, homework, behaviour records
 * and private messages could sit in the on-disk cache of a shared device long
 * after the parent signed out.
 *
 * WHY `no-store` AND NOT THE ALTERNATIVES. `no-cache` permits storage and only
 * forces revalidation -- the bytes are still written down, which is the part
 * that matters on a shared machine. `private` bars shared caches and says
 * nothing about the browser's own. Only `no-store` forbids writing it at all.
 *
 * WHY BLANKET, AND WHY HERE RATHER THAN IN THE PROXY. Blanket, because nothing
 * in this app relies on HTTP caching of an API response: TanStack Query caches
 * in memory on the client, and the frontend proxy sets
 * `accept-encoding: identity`, so no CDN layer is deriving any benefit to lose.
 * The default therefore costs approximately nothing, and -- the actual reason --
 * no endpoint can leak by omission. An endpoint that genuinely wants caching
 * opts out explicitly by calling `res.setHeader` in its handler, which works
 * because this runs before the handler does. See ADR-0050.
 *
 * Here rather than in `frontend/src/app/api/v1/[...path]/route.ts`, because
 * `mashov-api.mitya.dev` is publicly reachable on its own hostname: fixing only
 * the proxy would leave the direct host exposed. Fixing the backend covers
 * both, since the proxy copies upstream headers wholesale.
 *
 * Exported as a plain function rather than a `NestMiddleware` class so it is
 * unit-testable without a Nest module, and registrable with the same
 * `app.use(...)` that applies helmet.
 */
export function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

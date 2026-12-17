/**
 * The one Open Graph card: its geometry, its alt text, and where it is served.
 *
 * Shared because two places need the same numbers and must not drift.
 * `app/opengraph-image.tsx` renders the PNG at this size, and
 * `app/auth/sign-in/page.tsx` has to restate it in its own `openGraph.images`.
 *
 * WHY THE PAGE HAS TO RESTATE IT. Next's file convention injects og:image (plus
 * :alt, :type, :width and :height) into the segment that holds
 * `opengraph-image.tsx` and its descendants -- but a page that declares
 * `openGraph` REPLACES that whole resolved object rather than merging into it.
 * `/auth/sign-in` declares one, to give the card its own title and description,
 * and it is also the only page in this app a crawler can reach: everything else
 * is behind the session gate and emits noindex. So without this the single
 * indexable page was the single page with no card. Verified against a real
 * build, both ways round.
 *
 * `path` is deliberately the bare route. The file convention emits it with a
 * per-build cache-busting query (`/opengraph-image?7d6a74701a40cd56`) that
 * nothing outside Next's metadata resolver can generate; the unsuffixed path
 * serves the same bytes, and a social crawler re-fetches on its own schedule
 * rather than relying on the URL changing.
 *
 * `/opengraph-image` is also listed in `middleware.ts`'s PUBLIC_FILES. It has to
 * be: crawlers fetch the card anonymously, and gated it answered 307 to the
 * sign-in page.
 */
export const OG_CARD = {
  path: '/opengraph-image',
  width: 1200,
  height: 630,
  alt: 'מרכז הורים — ממשק מאוחד לנתוני בית הספר',
  contentType: 'image/png',
} as const;

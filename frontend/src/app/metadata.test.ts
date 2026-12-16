import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Metadata } from 'next';
import { OG_CARD } from '@/lib/og-card';

// `next/font/local` is a build-time shim: under `next build` a webpack loader
// rewrites each call into the generated @font-face and class names, so the
// runtime export is not callable and importing layout.tsx throws without this.
// Only `metadata` is under test here; the font wiring has its own coverage in
// tests/e2e/fonts.spec.ts, against a real build.
vi.mock('next/font/local', () => ({
  default: () => ({ className: 'font-stub', variable: '--font-stub', style: {} }),
}));

/**
 * How the root layout's social metadata survives a page that sets its own.
 *
 * Next does NOT deep-merge `openGraph`: a page that declares the key replaces
 * the layout's object wholesale. Only `/auth/sign-in` declares one, and it is
 * also the only page a crawler can reach -- everything else is behind the
 * session gate and emits noindex -- so a field dropped there is a field dropped
 * from the one card this app ever renders. Nothing in the type system says so,
 * which is why it is asserted here.
 */

/** The fields the root layout sets and a page-level override must restate. */
const INHERITED_OG_FIELDS = ['type', 'locale', 'siteName'] as const;

const layout = (await import('./layout')) as { metadata: Metadata };
const signIn = (await import('./auth/sign-in/page')) as { metadata: Metadata };

describe('root layout metadata', () => {
  it('ships an opengraph-image route for pages to inherit a card image from', () => {
    // The file convention, not a metadata field: Next turns
    // `app/opengraph-image.tsx` into `/opengraph-image` and injects the
    // `og:image` tags at build time, so there is nothing in `metadata` to
    // assert. The rendered tag is covered in tests/e2e/seo.spec.ts; this just
    // keeps the file from being deleted as unreferenced -- nothing imports it.
    expect(existsSync(resolve('src/app/opengraph-image.tsx'))).toBe(true);
  });

  it('declares the og fields a page-level override has to restate', () => {
    for (const field of INHERITED_OG_FIELDS) {
      expect(layout.metadata.openGraph).toHaveProperty(field);
    }
  });
});

describe('sign-in page metadata', () => {
  it('restates every og field the layout sets, because Next replaces rather than merges', () => {
    // The bug this is here to stop coming back: the page declared only
    // title/description, so the one indexable page in the app served an
    // og:title with no og:type, no og:locale and no og:site_name.
    const pageOg = signIn.metadata.openGraph as Record<string, unknown>;
    const layoutOg = layout.metadata.openGraph as Record<string, unknown>;

    for (const field of INHERITED_OG_FIELDS) {
      expect(pageOg[field]).toEqual(layoutOg[field]);
    }
  });

  it('still overrides the title and description with its own', () => {
    // The override has a point -- these differ from the layout's on purpose.
    // Restating the inherited fields must not turn into copying everything.
    const pageOg = signIn.metadata.openGraph as Record<string, unknown>;
    const layoutOg = layout.metadata.openGraph as Record<string, unknown>;

    expect(pageOg.title).not.toEqual(layoutOg.title);
    expect(pageOg.description).not.toEqual(layoutOg.description);
  });
  it('keeps the card image, which the override would otherwise drop', () => {
    // Measured, not assumed: with no page-level `openGraph` at all, Next's
    // file convention injects og:image, :alt, :type, :width and :height from
    // app/opengraph-image.tsx. Declaring the key replaces that whole resolved
    // object, so the only page a crawler can reach was the one page with no
    // card. Restating `images` is what puts it back.
    const pageOg = signIn.metadata.openGraph as { images?: unknown };

    expect(pageOg.images).toEqual([
      { url: OG_CARD.path, width: OG_CARD.width, height: OG_CARD.height, alt: OG_CARD.alt },
    ]);
  });
});

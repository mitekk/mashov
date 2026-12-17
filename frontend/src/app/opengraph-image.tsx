import { ImageResponse } from 'next/og';
import { OG_CARD } from '@/lib/og-card';
import { toVisualOrder } from '@/lib/satori-bidi';

/**
 * The social card, generated at build time rather than committed as an asset.
 *
 * `public/` holds only `favicon.svg`, so there was no artwork to point at and
 * no designer in the loop; `ImageResponse` renders this markup to a PNG during
 * `next build`, which keeps the build hermetic (see ADR-0043 -- nothing here
 * touches the network).
 *
 * TWO THINGS HERE ARE MEASURED, NOT ASSUMED, and both fail silently if changed.
 *
 * NO CUSTOM FONT. Satori -- the renderer behind `ImageResponse` -- reads ttf,
 * otf and woff but NOT woff2, and `src/assets/fonts/` holds woff2 only. The
 * Hebrew therefore renders in Satori's own bundled face, which was confirmed to
 * cover these glyphs by rendering the card and looking at the PNG. A glyph it
 * lacks comes out as a blank box, not as an error.
 *
 * TEXT IS REORDERED BY HAND. Satori implements no bidi algorithm, so it draws
 * Hebrew mirrored (`מרכז הורים` as `םירוה זכרמ`) and `direction: 'rtl'` does not
 * help -- both measured against a real build. `toVisualOrder` does the
 * reordering and throws on anything it cannot place correctly, so adding a
 * Latin word or a digit to the lines below breaks the BUILD rather than
 * shipping a scrambled card. The source strings stay in readable logical
 * order; only what Satori sees is reversed.
 *
 * `alt` and `size` are re-exported from the shared card constants so the page
 * metadata that has to restate them cannot drift; see `lib/og-card.ts`.
 */
export const alt = OG_CARD.alt;
export const size = { width: OG_CARD.width, height: OG_CARD.height };
export const contentType = OG_CARD.contentType;

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          // Right-aligned, like the app. `direction: 'rtl'` is deliberately
          // absent: it does nothing in Satori, and leaving it in would suggest
          // the reordering above is belt-and-braces rather than the only thing
          // holding the card together.
          alignItems: 'flex-end',
          justifyContent: 'center',
          padding: '96px',
          // The theme colour from layout.tsx's viewport, deepened into a
          // gradient so the card reads as the app rather than as a flat swatch.
          background: 'linear-gradient(135deg, #4f85bb 0%, #2f5f8f 100%)',
          color: '#ffffff',
        }}
      >
        <div style={{ display: 'flex', fontSize: 104, fontWeight: 700 }}>
          {toVisualOrder('מרכז הורים')}
        </div>
        <div style={{ display: 'flex', marginTop: 24, fontSize: 44, opacity: 0.92 }}>
          {toVisualOrder('ציונים, שיעורי בית ומסרים במקום אחד')}
        </div>
      </div>
    ),
    size,
  );
}

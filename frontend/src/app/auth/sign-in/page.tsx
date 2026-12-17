import type { Metadata } from 'next';
import { OG_CARD } from '@/lib/og-card';
import SignInPageClient from './SignInPageClient';

export const metadata: Metadata = {
  title: 'כניסה למרכז הורים',
  description: 'התחברו למרכז הורים — צפו בציונים, שיעורי בית והודעות של ילדכם דרך מערכת משוב',
  alternates: {
    canonical: '/auth/sign-in',
  },
  // Everything except `title` and `description` here is RESTATED from the root
  // layout, not inherited. Next replaces `openGraph` wholesale when a page
  // declares the key rather than deep-merging it, and that includes the
  // og:image the `app/opengraph-image.tsx` file convention resolves onto the
  // root segment. This page is the only one a crawler can reach -- everything
  // else is gated and emits noindex -- so the override had quietly made the one
  // indexable page the one page with no og:type, no og:locale, no og:site_name
  // and no card image at all.
  //
  // src/app/metadata.test.ts asserts this stays in step with the layout, and
  // tests/e2e/seo.spec.ts asserts the tags reach the rendered HTML.
  openGraph: {
    type: 'website',
    locale: 'he_IL',
    siteName: 'מרכז הורים',
    title: 'כניסה | מרכז הורים',
    description: 'התחברו למרכז הורים — צפו בציונים, שיעורי בית והודעות של ילדכם דרך מערכת משוב',
    images: [
      {
        url: OG_CARD.path,
        width: OG_CARD.width,
        height: OG_CARD.height,
        alt: OG_CARD.alt,
      },
    ],
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function SignInPage() {
  return <SignInPageClient />;
}

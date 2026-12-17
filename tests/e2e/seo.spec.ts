import { test, expect, type APIRequestContext } from '@playwright/test';

async function getResponseBody(request: APIRequestContext, path: string): Promise<string> {
  const response = await request.get(path);
  expect(response.ok()).toBeTruthy();
  return response.text();
}

function expectNoindexNofollow(html: string): void {
  expect(html).toMatch(/<meta[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex[^"']*nofollow[^"']*["'][^>]*>/i);
}

test.describe('SEO metadata and crawler policy', () => {
  test('robots.txt blocks private routes and points to sitemap', async ({ request }) => {
    const text = await getResponseBody(request, '/robots.txt');

    expect(text).toContain('User-agent: *');
    expect(text).toContain('Disallow: /home');
    expect(text).toContain('Disallow: /children');
    expect(text).toContain('Disallow: /inbox');
    expect(text).toContain('Disallow: /more');
    expect(text).toContain('Disallow: /auth/syncing');
    expect(text).toContain('Allow: /auth/sign-in');
    expect(text).toContain('Allow: /');
    expect(text).toContain('Sitemap: https://mashov.mitya.dev/sitemap.xml');
  });

  test('sitemap.xml includes only the public sign-in URL', async ({ request }) => {
    const xml = await getResponseBody(request, '/sitemap.xml');

    expect(xml).toContain('<loc>https://mashov.mitya.dev/auth/sign-in</loc>');
    expect(xml).not.toContain('/home</loc>');
    expect(xml).not.toContain('/children</loc>');
    expect(xml).not.toContain('/inbox</loc>');
    expect(xml).not.toContain('/more</loc>');
  });

  test('sign-in page exposes canonical, description, and social tags', async ({ request }) => {
    const html = await getResponseBody(request, '/auth/sign-in');

    expect(html).toContain('<title>כניסה למרכז הורים | מרכז הורים</title>');
    expect(html).toContain('name="description" content="התחברו למרכז הורים — צפו בציונים, שיעורי בית והודעות של ילדכם דרך מערכת משוב"');
    expect(html).toContain('rel="canonical" href="https://mashov.mitya.dev/auth/sign-in"');
    expect(html).toContain('property="og:title" content="כניסה | מרכז הורים"');
    expect(html).toContain('property="og:description" content="התחברו למרכז הורים — צפו בציונים, שיעורי בית והודעות של ילדכם דרך מערכת משוב"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('name="twitter:title" content="מרכז הורים"');
  });

  test('all private routes emit noindex,nofollow', async ({ request }) => {
    const privateRoutes = [
      '/home',
      '/children',
      '/inbox',
      '/more',
      '/auth/syncing',
      // The in-app auth screens. Every one of them sets noindex in its own
      // page.tsx; none was in this list, so nothing checked it.
      '/auth/mfa',
      '/auth/forgot-password',
      '/auth/reset-password',
      '/auth/complete-setup',
      '/children/student-guid-1',
      '/children/student-guid-1/homework/homework-1',
      '/children/student-guid-1/behavior/behavior-1',
      '/inbox/conversation-1',
    ];

    for (const path of privateRoutes) {
      const html = await getResponseBody(request, path);
      expectNoindexNofollow(html);
    }
  });
  test('sign-in keeps the og fields its own openGraph block would replace', async ({
    request,
  }) => {
    // Next does not deep-merge `openGraph`: a page that declares the key
    // replaces the root layout's resolved object entirely. /auth/sign-in
    // declares one, and it is the only page a crawler ever reaches, so these
    // four are restated in its metadata rather than inherited. Dropping any of
    // them is invisible except here.
    const html = await getResponseBody(request, '/auth/sign-in');

    expect(html).toContain('property="og:type" content="website"');
    expect(html).toContain('property="og:locale" content="he_IL"');
    expect(html).toContain('property="og:site_name" content="מרכז הורים"');
  });

  test('sign-in advertises a card image at its real dimensions', async ({ request }) => {
    const html = await getResponseBody(request, '/auth/sign-in');

    expect(html).toContain('property="og:image"');
    expect(html).toContain('/opengraph-image');
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('property="og:image:height" content="630"');

    // `summary` would crop the 1200x630 art to a small square. Next auto-fills
    // twitter:image from the resolved openGraph.images, but because `card` is
    // declared explicitly in layout.tsx its own auto-upgrade never fires, so
    // the value has to be right by hand.
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('name="twitter:image"');
  });

  test('the card image is a real PNG, served to an anonymous fetch', async ({ request }) => {
    // The status check matters as much as the bytes: this route sits behind the
    // same middleware as every page, and every social crawler fetches it with
    // no cookie. Gated, it answered 307 to an HTML sign-in page.
    // auth.spec.ts covers the unauthenticated case in the project that has no
    // session at all; this covers the content.
    const response = await request.get('/opengraph-image');

    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('image/png');

    const body = await response.body();
    expect(body.byteLength).toBeGreaterThan(1000);
    // PNG magic number -- proof it is an image and not an error page with an
    // optimistic content-type.
    expect([...body.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

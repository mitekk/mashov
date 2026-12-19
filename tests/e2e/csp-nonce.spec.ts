import { test, expect, type Page } from '@playwright/test';
import { InboxPage } from './pages/InboxPage';

/**
 * The nonce, proved in a browser rather than in a header.
 *
 * `security-headers.spec.ts` proves the policy ARRIVES and says what we meant.
 * Neither it nor the unit suite can prove the policy is SATISFIABLE: every
 * assertion there goes through `request.get()`, which never parses HTML, never
 * executes a script and never enforces CSP. That blind spot is exactly what
 * made `upgrade-insecure-requests` pass every header assertion while failing
 * 304 of 377 browser-driving tests.
 *
 * Two failures this layer exists to catch, both silent everywhere else:
 *
 *  - A nonce that does not reach a script. The page still renders its SSR
 *    shell, so a screenshot looks fine; what is gone is hydration, or the theme
 *    bootstrap, or GA. The only evidence is a console violation.
 *  - A theme bootstrap refused by the policy. It runs synchronously in <head>
 *    specifically to set the theme BEFORE first paint; blocked, the page paints
 *    light and React corrects it after hydration. A flash is invisible to every
 *    assertion that waits for the page to settle.
 */

const MOCK_ME = {
  mashovUserId: 'csp-parent-1',
  username: 'csp-parent',
  displayName: 'CSP Parent',
  schools: [
    {
      id: 'conn-mock-1',
      semel: 540175,
      schoolName: 'Test School',
      shortLabel: 'Test School',
      schoolYear: 2026,
    },
  ],
};

/** Just enough of the API for /inbox to reach its empty state. */
async function mockInboxRoutes(page: Page): Promise<void> {
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({ json: MOCK_ME }));
  await page.route('**/api/v1/dashboard', (route) =>
    route.fulfill({
      json: {
        freshness: { state: 'fresh', lastSyncAt: null, staleSources: [] },
        summary: {
          newConversations: 0,
          recentHomeworkCount: 0,
          recentBehaviorCount: 0,
          childrenCount: 0,
        },
        feed: [],
        children: [],
      },
    }),
  );
  await page.route('**/api/v1/mail/summary', (route) =>
    route.fulfill({ json: { newConversations: 0, recentConversations: [], lastSyncAt: null } }),
  );
  await page.route('**/api/v1/mail/conversations**', (route) =>
    route.fulfill({
      json: { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } },
    }),
  );
}

interface Violation {
  directive: string;
  blockedURI: string;
  sample: string;
}

/**
 * Every CSP violation the page reports, collected from before the first byte.
 *
 * `securitypolicyviolation` is the authoritative source -- it fires per refused
 * resource with the directive that refused it, which is what names the cause.
 * Console messages are collected too because a violation logged by the engine
 * without a matching event (Chromium does this for some inline cases) would
 * otherwise go unseen.
 *
 * The init script is injected through CDP, not as a <script> element, so it is
 * not itself subject to the policy it is here to observe.
 */
async function collectViolations(page: Page): Promise<string[]> {
  const consoleLines: string[] = [];
  page.on('console', (message) => {
    const text = message.text();
    if (/content security policy|Refused to (execute|load|apply)/i.test(text)) {
      consoleLines.push(text);
    }
  });

  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: Violation[] }).__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      (window as unknown as { __cspViolations: Violation[] }).__cspViolations.push({
        directive: event.effectiveDirective || event.violatedDirective,
        blockedURI: event.blockedURI,
        sample: event.sample,
      });
    });
  });

  return consoleLines;
}

async function readEvents(page: Page): Promise<Violation[]> {
  return page.evaluate(
    () => (window as unknown as { __cspViolations?: Violation[] }).__cspViolations ?? [],
  );
}

test.describe('CSP nonce, in a real browser', () => {
  test('loads /inbox with no CSP violation at all', async ({ page }) => {
    // The whole point of the change, end to end: a policy with a nonce and no
    // `'unsafe-inline'` has to be one this app can actually run under. If the
    // nonce fails to reach even one script Next injects, the violation lands
    // here and names the directive.
    const consoleLines = await collectViolations(page);
    await mockInboxRoutes(page);

    const inbox = new InboxPage(page);
    await inbox.navigate();

    expect(await readEvents(page), 'CSP violations on /inbox').toEqual([]);
    expect(consoleLines, 'CSP messages in the console on /inbox').toEqual([]);
  });

  test('loads the sign-in page with no CSP violation either', async ({ page }) => {
    // The one page an anonymous scanner reaches, and the one the round-2 CSP
    // was written for. It is also the only page in the suite that renders
    // without the auth bypass mattering.
    const consoleLines = await collectViolations(page);

    await page.goto('/auth/sign-in');
    await expect(page.getByTestId('sign-in-submit')).toBeVisible();

    expect(await readEvents(page), 'CSP violations on /auth/sign-in').toEqual([]);
    expect(consoleLines, 'CSP messages in the console on /auth/sign-in').toEqual([]);
  });

  test('runs the theme bootstrap before <body> exists, so dark mode never flashes', async ({
    page,
  }) => {
    // THE FAILURE NO HEADER ASSERTION CAN SEE. `layout.tsx` writes the theme
    // bootstrap as an inline <script> in <head> precisely so the `dark` class
    // and `color-scheme` are set before first paint. Under a nonced policy that
    // script needs the nonce; without it the browser refuses it, the page
    // paints light, and `useTheme`'s effect corrects it after hydration. Every
    // assertion that waits for the page to settle sees the corrected state.
    //
    // So this reads the state at the instant <body> is appended -- the document
    // element exists, the <head> scripts have run, and no React code can have:
    // hydration needs a body to hydrate.
    await page.addInitScript(() => {
      (window as unknown as { __themeAtBodyStart: unknown }).__themeAtBodyStart = null;
      // Observe `document`, NOT `document.documentElement`. An init script runs
      // before the parser has produced anything, so `documentElement` is still
      // null here and `observe(null)` throws -- which kills the script silently
      // and leaves the capture null for a reason that has nothing to do with
      // the theme. `document` always exists; `subtree` is what makes <body>
      // visible through it.
      new MutationObserver((_records, observer) => {
        if (!document.body) return;
        (window as unknown as { __themeAtBodyStart: unknown }).__themeAtBodyStart = {
          colorScheme: document.documentElement.style.colorScheme,
          dark: document.documentElement.classList.contains('dark'),
        };
        observer.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    // Emulated rather than stored: with no `mashov.theme` in localStorage the
    // bootstrap falls through to `prefers-color-scheme`, which makes `dark` an
    // assertion about the bootstrap's own logic rather than about a value
    // someone wrote earlier.
    await page.emulateMedia({ colorScheme: 'dark' });
    await mockInboxRoutes(page);

    const inbox = new InboxPage(page);
    await inbox.navigate();

    const atBodyStart = await page.evaluate(
      () => (window as unknown as { __themeAtBodyStart: { colorScheme: string; dark: boolean } | null }).__themeAtBodyStart,
    );

    expect(atBodyStart, 'the observer never fired -- <body> was in the first chunk?').not.toBeNull();
    // An empty `colorScheme` means the inline script never executed: nothing
    // else sets it on <html> before hydration.
    expect(atBodyStart!.colorScheme, 'theme bootstrap did not run before <body>').toBe('dark');
    expect(atBodyStart!.dark, '`dark` class was not set before <body>').toBe(true);
  });

  test('stamps the nonce from the response policy onto the theme bootstrap itself', async ({
    page,
  }) => {
    // The direct form of the test above, and the one that names the cause
    // fastest when it fails: the inline bootstrap's `nonce` attribute has to be
    // the value the response's own `Content-Security-Policy` lists. A mismatch
    // -- a nonce minted twice, or read from the wrong header -- refuses the
    // script with a policy that looks correct in a curl.
    const response = await page.goto('/auth/sign-in');
    const csp = response!.headers()['content-security-policy'];
    const policyNonce = /'nonce-([A-Za-z0-9+/_-]+={0,2})'/.exec(csp)?.[1];

    expect(policyNonce, 'no nonce in the response policy').toBeTruthy();

    // Read off the live DOM, not the HTML text: `nonce` is a property the
    // browser hides from `getAttribute` once parsed, which is itself part of
    // the protection (it stops an injected `[nonce]` selector from exfiltrating
    // it). `.nonce` still reads it from same-origin script.
    const bootstrapNonce = await page.evaluate(() => {
      const scripts = Array.from(document.querySelectorAll('head script'));
      const bootstrap = scripts.find((s) => s.textContent?.includes('mashov.theme'));
      return bootstrap ? (bootstrap as HTMLScriptElement).nonce : null;
    });

    expect(bootstrapNonce, 'no theme-bootstrap script in <head>').toBeTruthy();
    expect(bootstrapNonce).toBe(policyNonce);
  });
});

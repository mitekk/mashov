import { test, expect, type Page } from '@playwright/test';
import { AuthPage } from './pages/AuthPage';
import { StalenessPage } from './pages/StalenessPage';

/**
 * One parent's data must never be visible to the next one.
 *
 * This is the ONLY layer that exercises the real cause: the `QueryClient` is a
 * module singleton (`app/providers.tsx`), so it survives client-side
 * navigation, and no login path reset it. The unit layer cannot see this —
 * every test there builds its own client — and a `page.goto` back to the form
 * cannot either, because a new document means a new client.
 *
 * Hence `page.goBack()`: parent A signs in, reads a grade, and goes back to
 * the form the way a browser's own back button does. The client at that
 * moment still holds A's `['children']` and `['child-grades']`, both inside
 * their staleTime. Parent B then signs in, and must see nothing of A's.
 *
 * The assertions are on B's settled screens — A's child card absent once B's
 * is visible, A's grade absent on B's grades tab — not on the frames in
 * between. Deliberately: an "it never flashed" assertion is a race Playwright
 * cannot win from outside the page. What makes the settled check sufficient is
 * that `resetSessionCache` runs synchronously inside `loginMutation.onSuccess`
 * BEFORE the `router.push`, so there is no frame in which B's route reads from
 * a cache still holding A — and the suites in `lib/query-invalidation.test.ts`
 * and the four auth clients are what pin that ordering.
 */

const SCHOOL = {
  id: 'conn-stale',
  semel: 777777,
  schoolName: 'תיכון בדיקה',
  shortLabel: 'בדיקה',
  schoolYear: 2026,
};

const GUID_A = 'stale-guid-a';
const GUID_B = 'stale-guid-b';

/** Deliberately unmistakable, and different per parent. */
const GRADE_A = { id: 'grade-of-parent-a', value: 11 };
const GRADE_B = { id: 'grade-of-parent-b', value: 99 };

function child(studentGuid: string, fullName: string) {
  return {
    studentGuid,
    privateName: fullName.split(' ')[0],
    familyName: fullName.split(' ')[1] ?? '',
    fullName,
    classCode: 'ז',
    classNum: 1,
    gender: 'F',
    isActive: true,
    recentHomeworkCount: 0,
    recentBehaviorCount: 0,
    positiveBehaviorCount: 0,
    subjectCount: 1,
    latestUpdateAt: null,
    schoolId: SCHOOL.id,
    schoolName: SCHOOL.schoolName,
    schoolShortLabel: SCHOOL.shortLabel,
    semel: SCHOOL.semel,
  };
}

function grade(studentGuid: string, seed: { id: string; value: number }) {
  return {
    id: seed.id,
    studentGuid,
    gradingEventId: 1,
    grade: seed.value,
    gradingPeriod: 1,
    gradeTypeId: 1,
    gradeType: 'מבחן',
    gradingEvent: 'מבחן ראשון',
    groupId: 10,
    groupName: 'מתמטיקה',
    subjectName: 'מתמטיקה',
    teacherName: 'מורה',
    eventDate: '2026-11-01',
    enteredAt: '2026-11-02T08:00:00.000Z',
    updatedAt: '2026-11-02T08:00:00.000Z',
  };
}

/**
 * Who the backend currently thinks is signed in.
 *
 * One mutable value behind every route, rather than re-registering routes
 * mid-test: Playwright matches the LAST registered handler, so re-routing a
 * path a second time is how a spec ends up asserting against a handler it did
 * not mean to install.
 */
type Parent = 'a' | 'b';

async function seed(page: Page, state: { current: Parent }): Promise<void> {
  const json = <T>(body: T) => ({ json: body as Record<string, unknown> });
  const currentChild = () =>
    state.current === 'a' ? child(GUID_A, 'מיקה א') : child(GUID_B, 'נועה ב');
  const currentGrade = () =>
    state.current === 'a' ? grade(GUID_A, GRADE_A) : grade(GUID_B, GRADE_B);

  // Registered FIRST, so every specific route below wins. An unanticipated
  // endpoint would otherwise reach the real backend, answer 401, and
  // apiFetch's global handler would bounce the browser to /auth/sign-in.
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ json: { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } } }),
  );

  // A version that never moves: this spec is about the login reset, and a
  // probe-driven invalidation in the middle of it would be a second mechanism
  // explaining the same assertion.
  await page.route('**/api/v1/sync/data-version*', (route) =>
    route.fulfill({
      json: { sources: {}, version: 'v1-e2e-fixed', refreshing: false, connectionCount: 1 },
    }),
  );

  await page.route('**/api/v1/auth/schools*', (route) =>
    route.fulfill({ json: [{ semel: SCHOOL.semel, name: SCHOOL.schoolName, years: [2026] }] }),
  );
  await page.route('**/api/v1/auth/login', (route) =>
    route.fulfill({ json: { ok: true, isFirstLogin: false } }),
  );
  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill(
      json({
        mashovUserId: `parent-${state.current}`,
        username: `parent-${state.current}`,
        displayName: state.current === 'a' ? 'הורה א' : 'הורה ב',
        childrenCount: 1,
        schools: [SCHOOL],
      }),
    ),
  );
  await page.route('**/api/v1/children', (route) =>
    route.fulfill(
      json({ data: [currentChild()] }),
    ),
  );
  await page.route('**/api/v1/children/*/grades', (route) =>
    route.fulfill(
      json({ data: [currentGrade()] }),
    ),
  );
  await page.route('**/api/v1/children/*', (route) =>
    route.fulfill(json(currentChild())),
  );
  await page.route('**/api/v1/mail/summary', (route) =>
    route.fulfill(json({ newConversations: 0, recentConversations: [], lastSyncAt: null })),
  );
  await page.route('**/api/v1/dashboard', (route) =>
    route.fulfill(
      json({
        freshness: { state: 'fresh', lastSyncAt: null, staleSources: [] },
        summary: {
          newConversations: 0,
          recentHomeworkCount: 0,
          recentBehaviorCount: 0,
          childrenCount: 1,
        },
        feed: [],
        children: [currentChild()],
      }),
    ),
  );
}

async function signIn(page: Page, username: string): Promise<void> {
  const auth = new AuthPage(page);
  await auth.fillSchool(SCHOOL.schoolName);
  await auth.selectSchoolOption(SCHOOL.semel);
  await auth.fillCredentials(username, 'secret1');
  await auth.submit();
}

test.describe('A new session never reads the previous one', () => {
  test('does not show the previous parent the next parent\'s grade', async ({ page }) => {
    const state: { current: Parent } = { current: 'a' };
    await seed(page, state);
    const stale = new StalenessPage(page);

    // Parent A: sign in, read a grade. Both ['children'] and
    // ['child-grades', guid] are now cached, inside their staleTime.
    await new AuthPage(page).navigate();
    await signIn(page, 'parent-a');
    await page.waitForURL((url) => url.pathname === '/');
    await expect(stale.childCard(GUID_A)).toBeVisible({ timeout: 15_000 });

    await stale.openGradesByClicking(GUID_A);
    await expect(stale.gradeItem(GRADE_A.id)).toBeVisible();

    // Back to the form the way a back button does it: one document, one
    // QueryClient, A's data still in it.
    await stale.goBackToSignIn();

    // Parent B signs in.
    state.current = 'b';
    await signIn(page, 'parent-b');
    await page.waitForURL((url) => url.pathname === '/');

    // Not even for a frame: A's card must never reappear, and B's own child
    // must be the one on screen.
    await expect(stale.childCard(GUID_B)).toBeVisible({ timeout: 15_000 });
    await expect(stale.childCard(GUID_A)).toHaveCount(0);

    await stale.openGradesByClicking(GUID_B);
    await expect(stale.gradeItem(GRADE_B.id)).toBeVisible();
    await expect(stale.gradeItem(GRADE_A.id)).toHaveCount(0);
  });

  test('keeps the school directory, so the sign-in form never blanks', async ({ page }) => {
    // `clear()` would have taken ['schools'] with it -- and that query is
    // ACTIVE on the page doing the reset, so the parent would watch the
    // autocomplete they just used empty itself while the push happened.
    const state: { current: Parent } = { current: 'a' };
    await seed(page, state);
    const stale = new StalenessPage(page);
    let schoolRequests = 0;
    await page.route('**/api/v1/auth/schools*', (route) => {
      schoolRequests += 1;
      return route.fulfill({
        json: [{ semel: SCHOOL.semel, name: SCHOOL.schoolName, years: [2026] }],
      });
    });

    await new AuthPage(page).navigate();
    await signIn(page, 'parent-a');
    await page.waitForURL((url) => url.pathname === '/');
    await expect(stale.childCard(GUID_A)).toBeVisible({ timeout: 15_000 });
    const afterFirstSignIn = schoolRequests;

    await stale.goBackToSignIn();

    // The list is still cached, so the form renders its options without
    // another round trip.
    await new AuthPage(page).fillSchool(SCHOOL.schoolName);
    await expect(
      page.getByRole('option', { name: new RegExp(String(SCHOOL.semel)) }),
    ).toBeVisible();
    expect(schoolRequests).toBe(afterFirstSignIn);
  });
});

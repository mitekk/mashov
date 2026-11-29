import { test, expect, type Page } from '@playwright/test';
import { ChildrenPage } from './pages/ChildrenPage';
import { InboxPage } from './pages/InboxPage';

/**
 * The school filter, and the rule that makes the whole feature safe to ship:
 * every school-aware surface renders nothing below two connected schools, so a
 * one-school household's DOM is unchanged.
 *
 * The filter lives in `?school=`, not in state or localStorage. A persisted
 * filter that silently hides one of a parent's children is the worst failure
 * this feature can have; a URL resets on a fresh visit, survives the back
 * button, and is visible in a support screenshot.
 */

const SCHOOL_A = {
  id: 'conn-a',
  semel: 540175,
  schoolName: 'אורט רמון',
  shortLabel: 'אורט רמון',
  schoolYear: 2026,
};
const SCHOOL_B = {
  id: 'conn-b',
  semel: 999999,
  schoolName: 'תיכון רמון',
  shortLabel: 'תיכון רמון',
  schoolYear: 2026,
};

function child(overrides: Record<string, unknown>) {
  return {
    studentGuid: 'guid-x',
    privateName: 'ילד',
    familyName: 'כלשהו',
    fullName: 'ילד כלשהו',
    classCode: 'ז',
    classNum: 1,
    gender: 'M',
    isActive: true,
    recentHomeworkCount: 0,
    recentBehaviorCount: 0,
    positiveBehaviorCount: 0,
    subjectCount: 0,
    latestUpdateAt: null,
    schoolId: null,
    schoolName: null,
    schoolShortLabel: null,
    semel: null,
    ...overrides,
  };
}

const CHILD_A = child({
  studentGuid: 'guid-a',
  fullName: 'מיקה קורס',
  schoolId: SCHOOL_A.id,
  schoolName: SCHOOL_A.schoolName,
  schoolShortLabel: SCHOOL_A.shortLabel,
  semel: SCHOOL_A.semel,
});
const CHILD_B = child({
  studentGuid: 'guid-b',
  fullName: 'נועה קורס',
  schoolId: SCHOOL_B.id,
  schoolName: SCHOOL_B.schoolName,
  schoolShortLabel: SCHOOL_B.shortLabel,
  semel: SCHOOL_B.semel,
});

async function seed(
  page: Page,
  options: { schools: typeof SCHOOL_A[]; children: Array<Record<string, unknown>> },
): Promise<void> {
  // Registered FIRST, so every specific route below takes precedence.
  //
  // Any endpoint this spec does not anticipate would otherwise reach the real
  // backend, answer 401, and send apiFetch's global handler to /auth/sign-in --
  // which looks exactly like a missing chip. These specs are about the school
  // surfaces, not about which other queries the app shell happens to issue, so
  // an unmatched call gets a benign empty payload rather than an eviction.
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({
      json: { data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } },
    }),
  );

  // Every authenticated page now issues one `GET /sync/data-version`
  // (`DataVersionWatcher`). The catch-all above would answer it with a
  // paginated empty list -- harmless, since the watcher ignores an answer it
  // cannot diff -- but an explicit, well-formed fulfil keeps the probe out of
  // the picture entirely, with a version that never moves.
  await page.route('**/api/v1/sync/data-version*', (route) =>
    route.fulfill({
      json: { sources: {}, version: 'v1-e2e-fixed', refreshing: false, connectionCount: 1 },
    }),
  );

  await page.route('**/api/v1/auth/me', (route) =>
    route.fulfill({
      json: {
        mashovUserId: 'e2e-parent-1',
        username: 'e2e-parent',
        displayName: 'E2E Parent',
        schools: options.schools,
      },
    }),
  );
  await page.route('**/api/v1/children', (route) =>
    route.fulfill({ json: { data: options.children } }),
  );
  await page.route('**/api/v1/mail/summary', (route) =>
    route.fulfill({ json: { newConversations: 0, recentConversations: [], lastSyncAt: null } }),
  );
  // The app shell fetches the dashboard on EVERY page, so this is not optional
  // even on /children: a wrong-shaped payload here takes the whole layout
  // down, heading and all.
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

  await page.route('**/api/v1/settings/source-health', (route) =>
    route.fulfill({ json: { sources: [], overallState: 'fresh', lastFullSyncAt: null } }),
  );
}

test.describe('School filter', () => {
  test('is absent entirely with one connected school', async ({ page }) => {
    // The no-regression rule. One school means the chip row does not exist --
    // not that it exists with a single option.
    await seed(page, { schools: [SCHOOL_A], children: [CHILD_A] });
    const children = new ChildrenPage(page);

    await children.navigate();

    await expect(children.schoolFilterChips).toHaveCount(0);
    await expect(children.schoolBadge('guid-a')).toHaveCount(0);
  });

  test('appears with two connected schools', async ({ page }) => {
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    const children = new ChildrenPage(page);

    await children.navigate();

    await expect(children.schoolFilterChips).toBeVisible();
    await expect(children.schoolFilterChip('all')).toBeVisible();
    await expect(children.schoolFilterChip(SCHOOL_A.semel)).toBeVisible();
    await expect(children.schoolFilterChip(SCHOOL_B.semel)).toBeVisible();
  });

  test('labels each child with its own school', async ({ page }) => {
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    const children = new ChildrenPage(page);

    await children.navigate();

    await expect(children.schoolBadge('guid-a')).toHaveText(SCHOOL_A.shortLabel);
    await expect(children.schoolBadge('guid-b')).toHaveText(SCHOOL_B.shortLabel);
  });

  test('pressing a chip writes ?school= and narrows the list', async ({ page }) => {
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    const children = new ChildrenPage(page);
    await children.navigate();

    await children.filterBySchool(SCHOOL_B.semel);

    expect(page.url()).toContain(`school=${SCHOOL_B.semel}`);
    await expect(children.childCard('guid-b')).toBeVisible();
    await expect(children.childCard('guid-a')).toHaveCount(0);
  });

  test('a deep link applies the filter on first paint', async ({ page }) => {
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    const children = new ChildrenPage(page);

    await page.goto(`/children?school=${SCHOOL_A.semel}`);
    await expect(children.childCard('guid-a')).toBeVisible();

    await expect(children.childCard('guid-b')).toHaveCount(0);
    await expect(children.schoolFilterChip(SCHOOL_A.semel)).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  test('an unknown ?school= shows everything rather than nothing', async ({ page }) => {
    // The decisive safety case. A school since unlinked, a hand-edited URL or
    // a stale bookmark must not produce an empty app.
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    const children = new ChildrenPage(page);

    await page.goto('/children?school=zzz');

    await expect(children.childCard('guid-a')).toBeVisible();
    await expect(children.childCard('guid-b')).toBeVisible();
    await expect(children.schoolFilterChip('all')).toHaveAttribute('aria-pressed', 'true');
  });

  test('going back to all schools clears the param', async ({ page }) => {
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    const children = new ChildrenPage(page);
    await page.goto(`/children?school=${SCHOOL_A.semel}`);
    await expect(children.childCard('guid-a')).toBeVisible();

    await children.filterBySchool('all');

    expect(page.url()).not.toContain('school=');
    await expect(children.childCard('guid-b')).toBeVisible();
  });

  test('a school with no children gets its own empty state and a working reset', async ({
    page,
  }) => {
    // Told the generic "no children" message, a parent concludes the school is
    // broken rather than that they are looking through a filter.
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A] });
    const children = new ChildrenPage(page);

    await page.goto(`/children?school=${SCHOOL_B.semel}`);
    await expect(page.getByText('אין ילדים בבית הספר הזה')).toBeVisible();

    await page.getByTestId('school-filter-reset-btn').click();

    await expect(children.childCard('guid-a')).toBeVisible();
    expect(page.url()).not.toContain('school=');
  });

  test('an unstamped child stays visible under every filter', async ({ page }) => {
    // NULL means "ownership unknown, re-stamp on the next roster refresh", not
    // "nobody's". Hiding such a child under a chip it can never match would
    // make them unreachable.
    await seed(page, {
      schools: [SCHOOL_A, SCHOOL_B],
      children: [CHILD_A, child({ studentGuid: 'guid-null', fullName: 'לא מסומן' })],
    });
    const children = new ChildrenPage(page);

    await page.goto(`/children?school=${SCHOOL_B.semel}`);

    await expect(children.childCard('guid-null')).toBeVisible();
  });
});

/** One inbox row, stamped to a school or to nobody. */
function conversationRow(
  conversationId: string,
  school: typeof SCHOOL_A | null,
): Record<string, unknown> {
  return {
    conversationId,
    subject: `נושא ${conversationId}`,
    senderNamePreview: 'מורה',
    sendTime: '2026-11-10T08:00:00Z',
    isNew: true,
    hasAttachments: false,
    preventReply: false,
    labels: [],
    lastFetchedAt: '2026-11-10T08:05:00Z',
    schoolId: school?.id ?? null,
    schoolShortLabel: school?.shortLabel ?? null,
  };
}

/** A full first page of A's mail, so B's row cannot fit on it. */
const A_PAGE_1 = Array.from({ length: 20 }, (_, index) =>
  conversationRow(`conv-a-${index + 1}`, SCHOOL_A),
);
const B_CONVERSATION = conversationRow('conv-b-1', SCHOOL_B);

/**
 * The conversations endpoint, answering the `schoolId` the client sends.
 *
 * Reading the query string is the whole point: the catch-all in `seed` matches
 * by URL glob alone, so a handler that ignored `?schoolId=` would answer the
 * filtered request with page 1 of everything -- and make a client-side filter,
 * which never sends the param at all, look green.
 */
async function routeConversations(
  page: Page,
  options: {
    unfiltered: Array<Array<Record<string, unknown>>>;
    bySchool: Record<string, Array<Record<string, unknown>>>;
  },
): Promise<void> {
  await page.route('**/api/v1/mail/conversations*', async (route) => {
    const url = new URL(route.request().url());
    const schoolId = url.searchParams.get('schoolId');
    const pageNumber = Number(url.searchParams.get('page') ?? '1');
    const pages = schoolId === null
      ? options.unfiltered
      : [options.bySchool[schoolId] ?? []];
    const data = pages[pageNumber - 1] ?? [];
    await route.fulfill({
      json: {
        data,
        pagination: {
          page: pageNumber,
          limit: 20,
          total: pages.flat().length,
          totalPages: pages.length,
        },
      },
    });
  });
}

test.describe('School filter — inbox', () => {
  test('reaches a school whose mail is not on page 1', async ({ page }) => {
    // The defect this fixes: filtering client-side over one fetched page left
    // B's mail behind an empty state with no way to load page 2, because the
    // load-more button lives inside the list the empty branch replaces.
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    await routeConversations(page, {
      unfiltered: [A_PAGE_1, [B_CONVERSATION]],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [B_CONVERSATION] },
    });
    const inbox = new InboxPage(page);
    await inbox.navigate();
    await expect(inbox.conversationItem('conv-a-1')).toBeVisible();
    await expect(inbox.conversationItem('conv-b-1')).toHaveCount(0);

    await inbox.filterBySchool(SCHOOL_B.semel);

    await expect(inbox.conversationItem('conv-b-1')).toBeVisible();
    await expect(inbox.conversationItem('conv-a-1')).toHaveCount(0);
  });

  test('switching chips drops a selection made under the previous one', async ({ page }) => {
    // The bulk bar's count reads the raw id array, so a selection carried
    // across a chip change showed "נבחרו 2" above an archive button that then
    // acted on one row -- a count disagreeing with a destructive action.
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    await routeConversations(page, {
      unfiltered: [A_PAGE_1],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [B_CONVERSATION] },
    });
    const inbox = new InboxPage(page);
    await inbox.navigate();
    await inbox.toggleConversationSelection('conv-a-1');
    await expect(inbox.bulkActionsBar).toBeVisible();

    await inbox.filterBySchool(SCHOOL_B.semel);

    await expect(inbox.bulkActionsBar).toHaveCount(0);
  });

  test('a school-scoped deep link still renders when /auth/me fails', async ({ page }) => {
    // The deep-link gate waits for `me`, and `useMe` has `retry: false`: a
    // non-401 failure leaves `data` undefined forever, so a gate that reads
    // "undefined" as "still loading" spins for ever -- with the error state
    // suppressed, because the query that owns `isError` never ran.
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    await routeConversations(page, {
      unfiltered: [A_PAGE_1],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [B_CONVERSATION] },
    });
    await page.route('**/api/v1/auth/me', (route) =>
      route.fulfill({
        status: 502,
        json: { error: { code: 'UPSTREAM_ERROR', message: 'upstream', details: [] } },
      }),
    );
    const inbox = new InboxPage(page);
    await page.goto(`/inbox?school=${SCHOOL_B.semel}`);

    // No `me` means no chips and no resolvable school, so the unfiltered
    // mailbox is the honest answer -- never an indefinite spinner.
    await expect(inbox.conversationItem('conv-a-1')).toBeVisible();
  });

  test('a school with no mail gets its own empty state', async ({ page }) => {
    // Told the generic "the mailbox is empty", a parent concludes the school
    // is broken rather than that they are looking through a filter.
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    await routeConversations(page, {
      unfiltered: [A_PAGE_1],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [] },
    });

    await page.goto(`/inbox?school=${SCHOOL_B.semel}`);

    await expect(page.getByText('אין דואר מבית הספר הזה')).toBeVisible();
  });

  test('says the mail badge counts every school while a filter is on', async ({ page }) => {
    // T13 finding 2. The nav badge's number is `DashboardService.getSummary`'s
    // `newConversations`, which is `unreadBadge(prisma, userId, mailScope)` —
    // household-global by `userId`, with no school parameter. (The finding named
    // `MailService.getSummary`; both are household-global the same way, and the
    // badge reads the dashboard's.) That is deliberate: a parent filtered to one
    // school still needs to know the other has mail. So the badge and the list
    // beneath it legitimately differ, and nothing on screen said so.
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    // Registered after the seed's, so it wins: a non-zero household-global
    // count is the whole point of the caption.
    await page.route('**/api/v1/dashboard', (route) =>
      route.fulfill({
        json: {
          freshness: { state: 'fresh', lastSyncAt: null, staleSources: [] },
          summary: {
            newConversations: 64,
            recentHomeworkCount: 0,
            recentBehaviorCount: 0,
            childrenCount: 2,
          },
          feed: [],
          children: [],
        },
      }),
    );
    await routeConversations(page, {
      unfiltered: [A_PAGE_1, [B_CONVERSATION]],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [B_CONVERSATION] },
    });

    await page.goto(`/inbox?school=${SCHOOL_B.semel}`);

    await expect(page.getByTestId('inbox-badge-scope-note')).toBeVisible();
    // The badge itself does NOT scope. That is the behaviour the caption
    // explains, so asserting it here is what stops a later "fix" scoping it.
    await expect(page.getByTestId('nav-inbox')).toContainText('64');
  });

  test('says nothing about the badge when there is no chip row to explain', async ({
    page,
  }) => {
    // `SchoolFilterChips` renders null below two schools, but the filter lives
    // in the URL — so a parent who unlinks school B and returns to a bookmarked
    // `/inbox?school=<A>` got a sentence about "every school" above one school,
    // no chip row, and nothing to clear. The caption explains the chips, so it
    // is gated on the same condition they are.
    await seed(page, { schools: [SCHOOL_A], children: [CHILD_A] });
    await routeConversations(page, {
      unfiltered: [A_PAGE_1],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1 },
    });

    await page.goto(`/inbox?school=${SCHOOL_A.semel}`);
    await expect(page.getByTestId('conversation-list')).toBeVisible();

    await expect(page.getByTestId('school-filter-chips')).toHaveCount(0);
    await expect(page.getByTestId('inbox-badge-scope-note')).toHaveCount(0);
  });

  test('says nothing about the badge when no filter is on', async ({ page }) => {
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    await routeConversations(page, {
      unfiltered: [A_PAGE_1, [B_CONVERSATION]],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [B_CONVERSATION] },
    });

    await page.goto('/inbox');

    await expect(page.getByTestId('inbox-badge-scope-note')).toHaveCount(0);
  });

  test('the filtered empty state clears the filter', async ({ page }) => {
    await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
    await routeConversations(page, {
      unfiltered: [A_PAGE_1],
      bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [] },
    });
    const inbox = new InboxPage(page);
    await page.goto(`/inbox?school=${SCHOOL_B.semel}`);
    await expect(page.getByTestId('inbox-school-filter-reset-btn')).toBeVisible();

    await page.getByTestId('inbox-school-filter-reset-btn').click();

    await expect(inbox.conversationItem('conv-a-1')).toBeVisible();
    expect(page.url()).not.toContain('school=');
  });

  /**
   * The three stacked controls on /inbox share one inline-start edge.
   *
   * In RTL that edge is the RIGHT one, and it is reached three different ways:
   * the header is a flex row pinned to main-start, the chip rail negates and
   * re-applies `.page-shell`'s padding (`.rail-bleed`), and the card list is
   * `max-w-3xl` with no `mx-auto` (`.measure`). Nothing couples them, so a
   * `justify-*` flip on any one of the three silently breaks the column --
   * which is exactly what an explicit `justify-end` on the header did once the
   * visible `<h1>` moved to `AppHeader` and became `sr-only`, leaving the
   * filter group as the only in-flow child and pushing it to the far left.
   *
   * `filter-unread` is the segmented control's first segment, so in RTL its
   * right edge IS the filter group's right edge -- no extra test id needed.
   */
  for (const width of [1280, 360]) {
    test(`keeps the filter group, chip rail and card list on one edge at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await seed(page, { schools: [SCHOOL_A, SCHOOL_B], children: [CHILD_A, CHILD_B] });
      await routeConversations(page, {
        unfiltered: [A_PAGE_1],
        bySchool: { [SCHOOL_A.id]: A_PAGE_1, [SCHOOL_B.id]: [B_CONVERSATION] },
      });
      const inbox = new InboxPage(page);
      await inbox.navigate();
      await expect(inbox.conversationItem('conv-a-1')).toBeVisible();

      const edge = async (locator: typeof inbox.filterUnreadButton) => {
        const box = await locator.boundingBox();
        if (!box) throw new Error('element has no box');
        return box.x + box.width;
      };

      const filterEdge = await edge(inbox.filterUnreadButton);
      const chipEdge = await edge(inbox.schoolFilterChip('all'));
      // The LIST, not `conversation-item-*`: that test id is on the inner
      // `<Link>`, inset from the card by the select checkbox's gutter.
      const listEdge = await edge(inbox.conversationList);

      expect(Math.abs(filterEdge - chipEdge)).toBeLessThanOrEqual(2);
      expect(Math.abs(filterEdge - listEdge)).toBeLessThanOrEqual(2);
    });
  }
});

import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearDataVersionBaseline,
  readDataVersionBaseline,
  writeDataVersionBaseline,
} from './data-version-baseline';
import { allContentQueryFamilies, familyMatcher } from './data-version-map';
import {
  invalidateAllHouseholdContent,
  invalidateFeedItemState,
  invalidateHouseholdScopedQueries,
  isChildScopedQueryKey,
  resetSessionCache,
} from './query-invalidation';

const GUID = 'student-guid-1';

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clearDataVersionBaseline();
});

/** `undefined` once the entry itself is gone, as opposed to merely stale. */
function cached(key: readonly unknown[]): unknown {
  return queryClient.getQueryData(key);
}

function invalidated(key: readonly unknown[]): boolean {
  return queryClient.getQueryState(key)?.isInvalidated === true;
}

describe('isChildScopedQueryKey', () => {
  it('matches the child workspace root', () => {
    expect(isChildScopedQueryKey(['child', GUID])).toBe(true);
  });

  it('matches a dedicated per-child root', () => {
    expect(isChildScopedQueryKey(['child-grades', GUID])).toBe(true);
  });

  it('matches a paged per-child root', () => {
    expect(isChildScopedQueryKey(['child-homework', GUID, 1, 'new'])).toBe(true);
  });

  it('matches the per-child releases leaf', () => {
    expect(isChildScopedQueryKey(['child', GUID, 'releases'])).toBe(true);
  });

  it('matches the per-child school-activities leaf', () => {
    expect(isChildScopedQueryKey(['child', GUID, 'school-activities'])).toBe(true);
  });

  it('does not match the household children list', () => {
    // `startsWith('child')` would: ['children'] is household-level data that is
    // invalidated rather than removed, so eating it here would blank the list.
    expect(isChildScopedQueryKey(['children'])).toBe(false);
  });

  it('does not match a mail thread', () => {
    expect(isChildScopedQueryKey(['conversation', 'conv-1'])).toBe(false);
  });

  it('does not match a key whose root is not a string', () => {
    expect(isChildScopedQueryKey([42])).toBe(false);
  });
});

describe('invalidateHouseholdScopedQueries', () => {
  beforeEach(() => {
    queryClient.setQueryData(['me'], { id: 'u1' });
    queryClient.setQueryData(['children'], [{ studentGuid: GUID }]);
    queryClient.setQueryData(['child', GUID], { studentGuid: GUID });
    queryClient.setQueryData(['child-grades', GUID], { subjects: [] });
    queryClient.setQueryData(['child', GUID, 'releases'], { releases: [] });
    queryClient.setQueryData(['child', GUID, 'school-activities'], { activities: [] });
  });

  it('removes the per-child releases and school-activities caches on unlink', () => {
    // The latent bug this replaces: the predicate tested
    // `queryKey[0].startsWith('child-')`, which never matches either of these
    // -- they are keyed `['child', guid, '<leaf>']`. Unlinking a school left
    // the departed child's releases and activities readable in the cache.
    invalidateHouseholdScopedQueries(queryClient);

    expect(cached(['child', GUID, 'releases'])).toBeUndefined();
    expect(cached(['child', GUID, 'school-activities'])).toBeUndefined();
  });

  it('removes the child workspace root as well as the prefixed per-child caches', () => {
    invalidateHouseholdScopedQueries(queryClient);

    expect(cached(['child', GUID])).toBeUndefined();
    expect(cached(['child-grades', GUID])).toBeUndefined();
  });

  it('keeps the household children list, invalidating rather than removing it', () => {
    // Removing it would flash the whole app shell through its empty state on
    // the way to a screen that is only showing one school fewer.
    invalidateHouseholdScopedQueries(queryClient);

    expect(cached(['children'])).toEqual([{ studentGuid: GUID }]);
    expect(invalidated(['children'])).toBe(true);
    expect(invalidated(['me'])).toBe(true);
  });
});

describe('invalidateAllHouseholdContent', () => {
  it('marks every content family stale, including the per-child leaf shapes', async () => {
    queryClient.setQueryData(['child-grades', GUID], { subjects: [] });
    queryClient.setQueryData(['child-notices', GUID], { notices: [] });
    queryClient.setQueryData(['conversations', 'all', null], { data: [] });
    queryClient.setQueryData(['dashboard'], { items: [] });
    queryClient.setQueryData(['child', GUID, 'releases'], { releases: [] });

    await invalidateAllHouseholdContent(queryClient);

    expect(invalidated(['child-grades', GUID])).toBe(true);
    expect(invalidated(['child-notices', GUID])).toBe(true);
    expect(invalidated(['conversations', 'all', null])).toBe(true);
    expect(invalidated(['dashboard'])).toBe(true);
    expect(invalidated(['child', GUID, 'releases'])).toBe(true);
  });

  it('keeps the cached values, so no screen blanks while the refetch is in flight', async () => {
    queryClient.setQueryData(['child-grades', GUID], { subjects: [] });

    await invalidateAllHouseholdContent(queryClient);

    expect(cached(['child-grades', GUID])).toEqual({ subjects: [] });
  });

  it('covers every family the source map governs', async () => {
    // Written against the map rather than a literal list, so adding a source
    // cannot leave the post-sync invalidation behind.
    for (const family of allContentQueryFamilies()) {
      const key = family.startsWith('child/')
        ? ['child', GUID, family.slice('child/'.length)]
        : [family, GUID];
      queryClient.setQueryData(key, { seeded: true });
    }

    await invalidateAllHouseholdContent(queryClient);

    const stale = queryClient
      .getQueryCache()
      .getAll()
      .filter((query) => !query.state.isInvalidated)
      .map((query) => query.queryKey);
    expect(stale).toEqual([]);
  });

  it('leaves a query no source governs alone', async () => {
    queryClient.setQueryData(['schools', 'tel'], [{ id: 's1' }]);
    queryClient.setQueryData(['attachment', 'href'], 'blob:1');

    await invalidateAllHouseholdContent(queryClient);

    expect(invalidated(['schools', 'tel'])).toBe(false);
    expect(invalidated(['attachment', 'href'])).toBe(false);
  });
});

describe('family overlap', () => {
  it('matches each per-child key from exactly one family', async () => {
    // Observed in the browser before this held: a manual refresh issued TWO
    // requests for /releases and /school-activities, because the bare
    // ['child'] family prefix-matched their keys and the leaf families
    // matched them again -- and invalidateQueries refetches with
    // cancelRefetch, so the second cancelled the first mid-flight.
    const keys: ReadonlyArray<readonly unknown[]> = [
      ['child', GUID],
      ['child', GUID, 'releases'],
      ['child', GUID, 'school-activities'],
      ['child-grades', GUID],
      ['child-homework', GUID, 1, 'new'],
    ];

    for (const queryKey of keys) {
      const matching = allContentQueryFamilies().filter((family) => {
        const filter = familyMatcher(family);
        if (filter.predicate) return filter.predicate({ queryKey });
        const prefix = filter.queryKey ?? [];
        return prefix.every((segment, index) => segment === queryKey[index]);
      });

      expect(matching, `${JSON.stringify(queryKey)} matched ${matching.join(', ')}`)
        .toHaveLength(1);
    }
  });

  it('still reaches every per-child shape', async () => {
    queryClient.setQueryData(['child', GUID], { student: {} });
    queryClient.setQueryData(['child', GUID, 'releases'], { releases: [] });
    queryClient.setQueryData(['child', GUID, 'school-activities'], { activities: [] });

    await invalidateAllHouseholdContent(queryClient);

    expect(invalidated(['child', GUID])).toBe(true);
    expect(invalidated(['child', GUID, 'releases'])).toBe(true);
    expect(invalidated(['child', GUID, 'school-activities'])).toBe(true);
  });
});

describe('invalidateFeedItemState', () => {
  it('marks the homework, behaviour and mail families stale', async () => {
    queryClient.setQueryData(['child-homework', GUID], { items: [] });
    queryClient.setQueryData(['child-behavior', GUID], { items: [] });
    queryClient.setQueryData(['conversations', 'all', null], { data: [] });
    queryClient.setQueryData(['mail-summary'], { unread: 1 });
    queryClient.setQueryData(['children'], [{ studentGuid: GUID }]);
    queryClient.setQueryData(['dashboard'], { items: [] });
    // `ChildSummary`'s four counts are the same numbers the list carries, and
    // a bulk action rewrites them: the workspace header is as stale as Home.
    queryClient.setQueryData(['child', GUID], { summary: { recentHomeworkCount: 3 } });
    // The live-read leaves under the same root are NOT the workspace, and
    // nothing a bulk action does can change them.
    queryClient.setQueryData(['child', GUID, 'releases'], { releases: [] });

    await invalidateFeedItemState(queryClient);

    expect(invalidated(['child', GUID])).toBe(true);
    expect(invalidated(['child', GUID, 'releases'])).toBe(false);
    expect(invalidated(['child-homework', GUID])).toBe(true);
    expect(invalidated(['child-behavior', GUID])).toBe(true);
    expect(invalidated(['conversations', 'all', null])).toBe(true);
    expect(invalidated(['mail-summary'])).toBe(true);
    expect(invalidated(['children'])).toBe(true);
    expect(invalidated(['dashboard'])).toBe(true);
  });

  it('leaves the families a bulk action cannot change alone', async () => {
    // The whole point of the narrower helper: archiving a notification used to
    // mark grades, notices, the timetable and the lesson plans stale too.
    queryClient.setQueryData(['child-grades', GUID], { subjects: [] });
    queryClient.setQueryData(['child-notices', GUID], { notices: [] });
    queryClient.setQueryData(['child-timetable', GUID], { days: [] });
    queryClient.setQueryData(['child-lesson-plans', GUID], { plans: [] });
    queryClient.setQueryData(['school-links'], { schools: [] });
    queryClient.setQueryData(['source-health'], { sources: [] });

    await invalidateFeedItemState(queryClient);

    expect(invalidated(['child-grades', GUID])).toBe(false);
    expect(invalidated(['child-notices', GUID])).toBe(false);
    expect(invalidated(['child-timetable', GUID])).toBe(false);
    expect(invalidated(['child-lesson-plans', GUID])).toBe(false);
    expect(invalidated(['school-links'])).toBe(false);
    expect(invalidated(['source-health'])).toBe(false);
  });

  it('invalidates strictly fewer families than a finished sync does', async () => {
    const seed = () => {
      for (const family of allContentQueryFamilies()) {
        const key = family.startsWith('child/')
          ? ['child', GUID, family.slice('child/'.length)]
          : [family, GUID];
        queryClient.setQueryData(key, { seeded: true });
      }
    };
    const staleCount = () =>
      queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.state.isInvalidated).length;

    seed();
    await invalidateFeedItemState(queryClient);
    const narrow = staleCount();

    queryClient.clear();
    seed();
    await invalidateAllHouseholdContent(queryClient);
    const wide = staleCount();

    expect(narrow).toBeGreaterThan(0);
    expect(narrow).toBeLessThan(wide);
  });
});

describe('resetSessionCache', () => {
  it('removes the previous session user', () => {
    queryClient.setQueryData(['me'], { id: 'parent-a' });
    queryClient.setQueryData(['children'], [{ studentGuid: GUID }]);
    queryClient.setQueryData(['child-grades', GUID], { subjects: [{ name: 'math' }] });
    queryClient.setQueryData(['dashboard'], { items: [] });

    resetSessionCache(queryClient);

    expect(cached(['me'])).toBeUndefined();
    expect(cached(['children'])).toBeUndefined();
    expect(cached(['child-grades', GUID])).toBeUndefined();
    expect(cached(['dashboard'])).toBeUndefined();
  });

  it("clears the version probe's baseline, not only its cache entry", () => {
    // `DataVersionWatcher` is mounted in `Providers` and never unmounts, so
    // removing `['data-version']` alone leaves the PREVIOUS parent's version
    // as the thing the next parent's first answer is diffed against -- and a
    // full family invalidation then lands on their still-loading cold queries.
    writeDataVersionBaseline({ version: 'v1-parent-a', sources: { grades: '2026-11-29T08:00:00.000Z' } });
    queryClient.setQueryData(['data-version'], { version: 'v1-parent-a' });

    resetSessionCache(queryClient);

    expect(cached(['data-version'])).toBeUndefined();
    expect(readDataVersionBaseline()).toBeNull();
  });

  it('keeps the public school directory', () => {
    // It is identical for every visitor, and it is ACTIVE on the page doing
    // the reset -- the sign-in form's own autocomplete reads it.
    queryClient.setQueryData(['schools'], [{ id: 's1', name: 'school' }]);

    resetSessionCache(queryClient);

    expect(cached(['schools'])).toEqual([{ id: 's1', name: 'school' }]);
  });

  it("keeps the sign-in page's own session probe", () => {
    // Page-local control state, and removing it revives it: the next render
    // rebuilds the query, the still-mounted probe refetches, finds the session
    // login just created, and navigates to `next` -- pulling a first-login
    // parent off /auth/syncing. See RESET_EXEMPT_ROOTS.
    queryClient.setQueryData(['sign-in-session-probe'], null);

    resetSessionCache(queryClient);

    expect(queryClient.getQueryCache().find({ queryKey: ['sign-in-session-probe'] })).toBeDefined();
  });

  it('keeps the mutation cache, so a shared sync pending state survives', () => {
    // `queryClient.clear()` would empty this. `useSyncRefresh` reads its
    // pending state from the mutation cache via `useIsMutating`, which is what
    // stops a second trigger starting a concurrent household sync.
    queryClient.getMutationCache().build(queryClient, { mutationKey: ['sync-refresh'] });

    resetSessionCache(queryClient);

    expect(queryClient.getMutationCache().getAll()).toHaveLength(1);
  });

  it('does not refetch the queries it is about to drop', () => {
    // `resetQueries` would: it refetches every ACTIVE query, and the active
    // queries at this instant belong to the session being left behind -- a
    // burst of pointless requests, possibly 401s against a dead cookie.
    let fetches = 0;
    queryClient.setQueryData(['children'], []);
    queryClient.setQueryDefaults(['children'], {
      queryFn: () => {
        fetches += 1;
        return Promise.resolve([]);
      },
    });

    resetSessionCache(queryClient);

    expect(fetches).toBe(0);
  });
});

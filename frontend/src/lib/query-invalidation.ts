import type { QueryClient } from '@tanstack/react-query';
import { clearDataVersionBaseline } from './data-version-baseline';
import {
  allContentQueryFamilies,
  familyMatcher,
  queryFamiliesForSources,
  type QueryFamilyId,
} from './data-version-map';

/**
 * Every query whose answer depends on which schools a household has.
 *
 * Deliberately NOT `queryClient.clear()`. Clearing drops `['me']`, and the app
 * shell renders from it -- so the whole layout flashes through its null state
 * on the way to a screen that is only showing one more school. Invalidating
 * keeps the current data on screen until the refetch lands.
 */
const HOUSEHOLD_SCOPED_KEYS = [
  'me',
  'school-links',
  'children',
  'dashboard',
  'conversations',
  'mail-summary',
  'source-health',
  'profile',
  'sync-status',
] as const;

/**
 * Query roots the session reset leaves alone, and why each one.
 *
 * - `schools` is the public school directory: identical for every visitor, not
 *   household data, and ACTIVE on the page doing the reset -- the sign-in
 *   form's own autocomplete reads it -- so dropping it would blank the control
 *   the parent is still looking at while the navigation happens.
 * - `sign-in-session-probe` is page-local CONTROL state, not data: it answers
 *   "was I already signed in?" for the page that is about to unmount. Removing
 *   it is worse than useless. `removeQueries` does not disturb a mounted
 *   observer, but the next render rebuilds the query -- and the login
 *   mutation's own state change IS that render -- so the still-`enabled` probe
 *   refetches, now finds the session login just created, and its effect
 *   `replace`s to `next`. A first-login parent would be pulled straight off
 *   /auth/syncing, skipping the first sync and ADR-0028's exits with it.
 */
const RESET_EXEMPT_ROOTS = ['schools', 'sign-in-session-probe'] as const;

/**
 * Whether this key belongs to ONE child rather than to the household.
 *
 * The per-child cache uses two shapes and the obvious predicate only covers
 * one of them. `['child-grades', guid]` and friends carry the `child-` prefix;
 * `useStudentReleases` and `useSchoolActivities` key on
 * `['child', guid, '<leaf>']` and `useChild` on `['child', guid]`, none of
 * which start with `child-`. A predicate written as `startsWith('child-')`
 * therefore left a departed child's releases and activities readable in the
 * cache after a school unlink.
 */
export function isChildScopedQueryKey(queryKey: readonly unknown[]): boolean {
  const first = queryKey[0];
  if (typeof first !== 'string') return false;
  // `startsWith('child')` alone would be worse: it also eats ['children'],
  // a household-level list that is invalidated, not removed.
  return first === 'child' || first.startsWith('child-');
}

export function invalidateHouseholdScopedQueries(queryClient: QueryClient): void {
  for (const key of HOUSEHOLD_SCOPED_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }

  // Per-child queries are keyed by studentGuid and carry no school segment --
  // a guid is globally unique and belongs to one school, so adding school to
  // the key would only fragment the cache. That makes predicate removal the
  // only way to reach them, and it is cheap: there are a handful per child.
  queryClient.removeQueries({
    predicate: (query) => isChildScopedQueryKey(query.queryKey),
  });
}

/**
 * Mark everything a sync can have changed as stale, after one has finished.
 *
 * Built from `SOURCE_QUERY_FAMILIES` rather than from a hand-written list,
 * which is what kept the five hand-rolled copies of this list drifting apart:
 * `useSyncRefresh` invalidated three keys (one of them dead), `/auth/syncing`
 * invalidated none, and `useFeedBulkActions` omitted notices and grades.
 *
 * Awaiting it is cheaper than the family count suggests. `invalidateQueries`
 * only REFETCHES queries with an active observer; an unmounted family is
 * merely marked stale and will refetch when something mounts it. On Home the
 * awaited set is a handful of requests, not one per family -- which is what
 * lets the refresh button hold its spinner until the screen is actually right.
 */
export async function invalidateAllHouseholdContent(queryClient: QueryClient): Promise<void> {
  await invalidateFamilies(queryClient, allContentQueryFamilies());
}

function invalidateFamilies(
  queryClient: QueryClient,
  families: readonly QueryFamilyId[],
): Promise<unknown> {
  return Promise.all(
    families.map((family) => queryClient.invalidateQueries(familyMatcher(family))),
  );
}

/**
 * The sources whose rows a feed bulk action rewrites.
 *
 * Marking read/unread or archiving from the feed changes per-item state on
 * homework, behaviour and mail rows, and nothing else. Running the post-sync
 * invalidation for that was over-broad by more than half the table -- it
 * marked grades, notices, the timetable and both lesson-plan families stale,
 * so archiving three notifications cost a refetch of every unrelated tab the
 * parent happened to have mounted.
 */
const FEED_ITEM_STATE_SOURCES = ['homework', 'behavior', 'mail_inbox', 'mail_counts'] as const;

/**
 * Mark stale what a feed bulk action can have changed, and no more.
 *
 * Derived from `SOURCE_QUERY_FAMILIES` like its wider sibling, so a source
 * that gains a family gains it here too -- the drift this helper exists to
 * stop is a hand-written list, not a wide one. `dashboard` is named directly
 * because it counts these same rows; the other two aggregates are not, because
 * `source-health` describes syncing and `school-links` school membership, and
 * a bulk action changes neither.
 */
export async function invalidateFeedItemState(queryClient: QueryClient): Promise<void> {
  await invalidateFamilies(queryClient, [
    ...queryFamiliesForSources(FEED_ITEM_STATE_SOURCES),
    'dashboard',
  ]);
}

/**
 * Drop the previous session's data when a new one begins.
 *
 * The QueryClient is a module singleton (`app/providers.tsx`), so it survives
 * client-side navigation: without this, signing in lands on a Home rendered
 * from the PREVIOUS parent's `['dashboard']`, `['children']` and `['child-*']`
 * entries, all still inside their staleTime. The 401 path never needed it --
 * `handle401Redirect` is a hard navigation -- and `useSignOut` clears.
 *
 * `removeQueries`, and neither of its neighbours:
 *
 * - `clear()` also empties the MUTATION cache, where `useSyncRefresh` keeps
 *   the shared pending state that stops two concurrent household syncs. It
 *   would also take `['schools']`.
 * - `resetQueries()` refetches every active query, and the active queries at
 *   this instant belong to the session being left behind -- a burst of
 *   pointless requests against a cookie that may already be dead.
 *
 * Removal is exact for an UNOBSERVED query. One that still has a mounted
 * observer is dropped from the cache all the same, but that observer's next
 * render rebuilds the query from its own options and refetches it -- which is
 * why `sign-in-session-probe` is exempt above rather than merely harmless.
 * Either way the destination page mounts cold and shows the loading states it
 * already has.
 *
 * The version probe needs one thing more than removal. Its `['data-version']`
 * entry goes with everything else, but the watcher's BASELINE lives outside
 * the cache (`lib/data-version-baseline.ts`) because the watcher is mounted in
 * `Providers` and never unmounts -- so without clearing it, the next parent's
 * first probe answer is diffed against the previous parent's version and fires
 * a full family invalidation into the cold queries their destination page is
 * still loading.
 */
export function resetSessionCache(queryClient: QueryClient): void {
  clearDataVersionBaseline();
  const keep = new Set<string>(RESET_EXEMPT_ROOTS);
  queryClient.removeQueries({
    predicate: (query) => {
      const first = query.queryKey[0];
      return typeof first !== 'string' || !keep.has(first);
    },
  });
}

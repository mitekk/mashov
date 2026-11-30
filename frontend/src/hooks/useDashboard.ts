import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { fetchDashboard } from '@/api/dashboard';
import { triggerSyncRefresh } from '@/api/sync';
import { clearDataVersionBaseline } from '@/lib/data-version-baseline';
import { DATA_VERSION_QUERY_KEY } from '@/lib/data-version-map';
import { invalidateAllHouseholdContent } from '@/lib/query-invalidation';

export function useDashboard() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: fetchDashboard,
    // `FreshnessBar` consumes this hook and is mounted app-wide, so this
    // interval is a per-open-tab load on our own database, not a user action.
    // It used to be 60s against sources a cron rewrote every 5-12 minutes;
    // nothing writes on that cadence any more, so polling that fast could only
    // re-read rows that had not changed. Window focus covers coming back to a
    // tab, and the refresh button covers wanting it now.
    staleTime: 120_000,
    refetchInterval: 300_000,
    // No `refetchOnWindowFocus`: the global default is `false` now, and
    // `DataVersionWatcher` is the single focus-driven revalidation path. It
    // invalidates this key by name whenever any source has actually moved,
    // which is strictly better than refetching on the chance that one did.
  });
}

/**
 * Shared by every sync trigger, so they report ONE pending state.
 *
 * The sync trigger lives inside the header's profile menu, and Radix unmounts
 * the menu's content on close -- a bare `useMutation`'s `isPending` dies with
 * it. A parent who fires a sync, closes the menu and opens it again would find
 * the item idle and enabled mid-sync, one tap from a second concurrent
 * household sync. `useIsMutating` against a shared key reads the mutation
 * cache instead, which outlives any one consumer, and keeps the same guarantee
 * for a second trigger added later.
 */
const SYNC_REFRESH_KEY = ['sync-refresh'] as const;

export function useSyncRefresh() {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: SYNC_REFRESH_KEY,
    // Explicitly argument-free: the header's refresh button refreshes the
    // whole household, and passing the function directly would make its
    // optional schoolId a required mutate() variable.
    mutationFn: () => triggerSyncRefresh(),
    onSuccess: async () => {
      // Keep mutation pending until active queries have been invalidated and
      // refetched -- both `/more`'s row spinners and this hook's own suite read
      // `isPending` as "the screen is not right yet".
      //
      // Every household family, not the two this used to name: a refresh that
      // brings in a new grade, a notice or a reply left `['child-grades']`,
      // `['child-notices']`, `['children']` and the whole mail cache sitting
      // inside their staleTime, so the button reported success over data it had
      // not touched. The awaited cost is smaller than the family count looks --
      // see `invalidateAllHouseholdContent`.
      //
      // What it is NOT bounded by is one round trip: a refetch that fails
      // takes the global `retry: 2` with it (1s then 2s of backoff,
      // `app/providers.tsx`), so a backend that is answering errors holds the
      // spinner ~3s past the last request. That is the right end of the
      // trade -- the alternative is reporting success over a screen that is
      // still wrong -- but it is why the spinner can outlast the mutation's
      // own request by seconds.
      await invalidateAllHouseholdContent(queryClient);
      // The line above already invalidated every household family, so the
      // probe has nothing left to tell anyone about this refresh. CLEARING the
      // baseline is what says so: its next answer then records a baseline
      // instead of diffing against the pre-refresh one and marking every
      // source it just refetched stale a second time.
      //
      // Invalidating the probe's cache ENTRY does not do that, and used to be
      // all this did -- which is why the second pass happened. It is still
      // worth doing, so the cached version and `refreshing` flag are current,
      // and deliberately not awaited: a parent's spinner should not wait on a
      // 200-byte request that changes nothing on screen.
      clearDataVersionBaseline();
      void queryClient.invalidateQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    },
  });

  // A sync started by ANY consumer, not only this instance's own.
  const running = useIsMutating({ mutationKey: SYNC_REFRESH_KEY }) > 0;

  const { mutate, mutateAsync, reset, isError, error } = mutation;

  // Deliberately narrow, and NOT `{ ...mutation, isPending: running }`:
  // spreading would leave `status`, `isIdle`, `isSuccess` and friends
  // describing only this instance, so a consumer writing the
  // equivalent-looking `status === 'pending'` would silently get the
  // un-shared answer and bring the double-sync back. What is not exposed
  // cannot disagree.
  //
  // Memoised so the object is safe to put in a dependency array; without it
  // every consumer's effects would re-run on each render of this hook.
  return useMemo(
    () => ({ mutate, mutateAsync, reset, isError, error, isPending: running }),
    [mutate, mutateAsync, reset, isError, error, running],
  );
}

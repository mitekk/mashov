'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchDataVersion } from '@/api/sync';
import type { DataVersion } from '@/types/api';
import {
  readDataVersionBaseline,
  writeDataVersionBaseline,
} from '@/lib/data-version-baseline';
import {
  AGGREGATE_QUERY_FAMILIES,
  DATA_VERSION_QUERY_KEY,
  changedSources,
  familyMatcher,
  queryFamiliesForSources,
  type QueryFamilyId,
} from '@/lib/data-version-map';

/**
 * The probe's `staleTime` AND, because of that, its focus floor.
 *
 * TanStack skips a focus refetch of a query that is still fresh, so
 * `staleTime` *is* the throttle -- no hand-rolled `visibilitychange`
 * listeners, no timestamps, no cleanup to get wrong.
 *
 * 30s because the tightest write cadence in the system is 15 minutes
 * (`mail_inbox`/`mail_counts`), everything else runs from 45 minutes to 7
 * days, and a manual refresh has its own explicit invalidation path. A floor
 * below ~30s could only re-ask a question whose answer cannot have changed.
 * It also equals the shortest `staleTime` already in the app
 * (`conversations`, `mail-summary`, `source-health`), so in the worst case a
 * tab-flipping parent adds one tiny request inside a window where those were
 * already entitled to refetch: no new behaviour class.
 */
export const DATA_VERSION_THROTTLE_MS = 30_000;

/** Matches `useDashboard`'s existing cadence rather than inventing a second one. */
export const DATA_VERSION_POLL_MS = 300_000;

/**
 * The cadence while the server reports a refresh in flight.
 *
 * This is what makes `refreshing` worth asking for. Version-only polling has a
 * hole: a tab that focuses MID-refresh sees an unchanged map, concludes
 * nothing has changed, and goes quiet for five minutes -- and the refresh then
 * lands with nobody watching. 5s matches `/auth/syncing`'s own order of
 * magnitude, and it applies only while a refresh is actually running, so it
 * costs nothing the rest of the time.
 */
export const DATA_VERSION_REFRESHING_POLL_MS = 5_000;

/** The sentinel the backend returns when it could not read `sync_run`. */
const UNAVAILABLE_VERSION = 'v1-unavailable';

/** An answer this client can actually diff against the last one. */
function isUsableAnswer(data: DataVersion | null | undefined): data is DataVersion {
  return (
    !!data &&
    typeof data.version === 'string' &&
    data.version !== UNAVAILABLE_VERSION &&
    typeof data.sources === 'object' &&
    data.sources !== null
  );
}

/**
 * Is there a session, judged by a CACHE READ and nothing else.
 *
 * A subscription to the query cache, NOT a query. Both halves of that matter:
 *
 * - **Not a query.** `useQuery({ queryKey: ['me'], queryFn: skipToken })` was
 *   the obvious way to write this and it is actively harmful: TanStack shares
 *   ONE `Query`'s options across every observer of a key, and the last
 *   observer to render owns them. Since this watcher re-renders on every probe
 *   answer, its `skipToken` would overwrite the real `useMe` query's own
 *   `queryFn` -- and `invalidateQueries` fetches through the QUERY's options,
 *   not the caller's. Every `invalidateQueries(['me'])` in the app then fails
 *   with `Missing queryFn` instead of refetching: this feature's own
 *   roster revalidation, and the pre-existing school link/unlink path.
 * - **Reactive.** The watcher mounts before `useMe` has answered, so a gate
 *   that read the cache once would never start probing at all.
 *
 * Deliberately NOT `useMe()` either: mounting that app-wide is the recorded
 * hazard verbatim -- its queryFn pushes to /auth/sign-in on a 401, and
 * `Providers` wraps the auth pages too, so a watcher built on it would eject a
 * parent in the middle of signing in. This issues no request at all.
 */
export function useSessionPresence(): boolean {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();

  return useSyncExternalStore(
    useCallback((onChange: () => void) => cache.subscribe(() => onChange()), [cache]),
    () => queryClient.getQueryData(['me']) !== undefined,
    // The server render has no cache to read, and the probe is client-only.
    () => false,
  );
}

/**
 * Revalidate the cache against the server's data version, on focus and on a
 * slow poll.
 *
 * This hook owns no navigation: it imports neither `next/navigation` nor
 * `useMe`, and the only thing it can do is call `invalidateQueries`. Together
 * with the `enabled` gate above and `fetchDataVersion`'s `treat401AsAnswer`,
 * that is three independent reasons a background probe can never sign a parent
 * out. A session expiring in a parked tab therefore does nothing; their next
 * real interaction hits `useMe`/`apiFetch` and gets the normal redirect, which
 * is the correct ordering.
 *
 * See ADR-0048.
 */
export function useDataVersionWatcher(): void {
  const queryClient = useQueryClient();
  const hasSession = useSessionPresence();

  const { data } = useQuery({
    queryKey: DATA_VERSION_QUERY_KEY,
    queryFn: fetchDataVersion,
    enabled: hasSession,
    staleTime: DATA_VERSION_THROTTLE_MS,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    // Faster while a refresh is in flight; see DATA_VERSION_REFRESHING_POLL_MS.
    // `refetchInterval` ignores `staleTime`, so the 30s focus floor does not
    // hold this back.
    refetchInterval: ({ state }) =>
      state.data?.refreshing ? DATA_VERSION_REFRESHING_POLL_MS : DATA_VERSION_POLL_MS,
    // A hidden tab costs nothing: the focus refetch covers coming back to it.
    refetchIntervalInBackground: false,
    // Overriding the global `retry: 2`. Two retries only triple the cost of a
    // blip and delay the useful answer, and the next focus retries anyway.
    retry: false,
    // The probe has to survive the unmount/mount gap of a route change, or
    // every navigation would reset the baseline and re-invalidate the world.
    gcTime: Infinity,
  });


  useEffect(() => {
    // `null` is the 401 answer; the sentinel means the server could not read
    // its own table. Neither is a statement about what changed, and treating
    // the sentinel's empty map as a change would invalidate everything on a
    // database hiccup.
    //
    // The shape check is not paranoia about our own backend: this path can be
    // handed anything a proxy, an offline page or a route interception decides
    // to answer with, and `changedSources` over a missing `sources` would
    // throw inside an effect -- taking the whole app down over a probe.
    if (!isUsableAnswer(data)) return;

    // Held in a module singleton, not a ref: `resetSessionCache` and
    // `useSyncRefresh` both have to be able to move it, and this component
    // never unmounts. See `lib/data-version-baseline.ts`.
    const previous = readDataVersionBaseline();
    writeDataVersionBaseline({ version: data.version, sources: data.sources });

    // The first answer is a baseline. The post-login case is already covered
    // by `resetSessionCache`, so there is nothing to gain from refetching the
    // world on every cold page load.
    if (!previous || previous.version === data.version) return;

    // A Set, not a concatenation: `familyMatcher`'s invariant is that a given
    // key matches at most one family, and two matches of the same family are
    // the same observed double fetch. The map's spec asserts the aggregates
    // are disjoint from every source row, so this is belt and braces -- but
    // the belt is one line.
    const families = new Set<QueryFamilyId>([
      ...queryFamiliesForSources(changedSources(previous.sources, data.sources)),
      // Whatever moved, these three fold over many sources: see the map.
      ...AGGREGATE_QUERY_FAMILIES,
    ]);

    for (const family of families) {
      void queryClient.invalidateQueries(familyMatcher(family));
    }
  }, [data, queryClient]);
}

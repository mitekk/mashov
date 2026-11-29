'use client';

import { useEffect, useRef } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchDataVersion } from '@/api/sync';
import type { DataVersion } from '@/types/api';
import {
  AGGREGATE_QUERY_FAMILIES,
  DATA_VERSION_QUERY_KEY,
  changedSources,
  familyMatcher,
  queryFamiliesForSources,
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
 * `queryFn: skipToken` makes this a reactive subscription to the `['me']`
 * entry that `AppHeader`'s own `useMe()` populates. It issues zero requests,
 * so it can never produce a 401.
 *
 * Deliberately NOT `useMe()`: mounting that app-wide is the recorded hazard
 * verbatim -- `useMe`'s own queryFn pushes to /auth/sign-in on a 401, and
 * `Providers` wraps the auth pages too, so a watcher built on it would eject a
 * parent in the middle of signing in.
 */
export function useSessionPresence(): boolean {
  const { data } = useQuery({ queryKey: ['me'], queryFn: skipToken });
  return data !== undefined;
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
    refetchInterval: DATA_VERSION_POLL_MS,
    // A hidden tab costs nothing: the focus refetch covers coming back to it.
    refetchIntervalInBackground: false,
    // Overriding the global `retry: 2`. Two retries only triple the cost of a
    // blip and delay the useful answer, and the next focus retries anyway.
    retry: false,
    // The probe has to survive the unmount/mount gap of a route change, or
    // every navigation would reset the baseline and re-invalidate the world.
    gcTime: Infinity,
  });

  /** The last version actually APPLIED, with the map it was computed from. */
  const applied = useRef<{ version: string; sources: Record<string, string | null> } | null>(
    null,
  );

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

    const previous = applied.current;
    applied.current = { version: data.version, sources: data.sources };

    // The first answer is a baseline. The post-login case is already covered
    // by `resetSessionCache`, so there is nothing to gain from refetching the
    // world on every cold page load.
    if (!previous || previous.version === data.version) return;

    const families = [
      ...queryFamiliesForSources(changedSources(previous.sources, data.sources)),
      // Whatever moved, these three fold over many sources: see the map.
      ...AGGREGATE_QUERY_FAMILIES,
    ];

    for (const family of families) {
      void queryClient.invalidateQueries(familyMatcher(family));
    }
  }, [data, queryClient]);
}

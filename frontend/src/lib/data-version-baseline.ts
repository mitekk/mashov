import type { DataVersion } from '@/types/api';

/**
 * The last data version the watcher ACTED on, held outside React.
 *
 * `useDataVersionWatcher` used to keep this in a `useRef`, which made it
 * unreachable from the two places that have to move it:
 *
 * - **Sign-in.** `DataVersionWatcher` is mounted in `Providers` and never
 *   unmounts, so a ref survives a session change. `resetSessionCache` drops
 *   the previous parent's `['data-version']` entry but could not drop the
 *   baseline beside it, so the next parent's first probe answer was diffed
 *   against the PREVIOUS parent's version, differed, and fired a full family
 *   invalidation into the new parent's still-loading cold queries -- which,
 *   under `cancelRefetch: true`, cancels and reissues every one of them.
 * - **A manual refresh.** `useSyncRefresh` has already invalidated every
 *   household family by hand, so the probe has nothing left to tell anyone.
 *   Clearing the baseline makes its next answer a baseline instead of a
 *   change, which is what removes the second, duplicate refetch pass
 *   ADR-0048 previously recorded as accepted.
 *
 * A module singleton, deliberately, for the same reason the `QueryClient` is
 * one (`app/providers.tsx`): it has to outlive every component that reads it,
 * and there is exactly one session per document. Test suites that mount the
 * watcher must therefore call `clearDataVersionBaseline()` in `beforeEach`,
 * or one test's baseline decides the next test's diff.
 */
export interface DataVersionBaseline {
  version: string;
  sources: DataVersion['sources'];
}

let baseline: DataVersionBaseline | null = null;

export function readDataVersionBaseline(): DataVersionBaseline | null {
  return baseline;
}

export function writeDataVersionBaseline(next: DataVersionBaseline): void {
  baseline = next;
}

/** The next answer becomes a baseline again, invalidating nothing. */
export function clearDataVersionBaseline(): void {
  baseline = null;
}

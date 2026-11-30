import { ApiError, apiFetch } from './client';
import type { DataVersion, SyncRefreshResponse, SyncStatus } from '@/types/api';

/**
 * `schoolId` narrows both endpoints to one connection.
 *
 * Omitted, they cover every school the household has -- which is what the
 * first-login screen wants. Named, they are what the add-school flow wants:
 * the parent is waiting on the school they just linked, not on a re-sync of
 * the one that was already working.
 */
function schoolQuery(schoolId?: string | null): string {
  return schoolId ? `?schoolId=${encodeURIComponent(schoolId)}` : '';
}

export function triggerSyncRefresh(schoolId?: string | null): Promise<SyncRefreshResponse> {
  return apiFetch<SyncRefreshResponse>(`/sync/refresh${schoolQuery(schoolId)}`, {
    method: 'POST',
  });
}

export function getSyncStatus(schoolId?: string | null): Promise<SyncStatus> {
  return apiFetch<SyncStatus>(`/sync/status${schoolQuery(schoolId)}`);
}

/**
 * "Has anything changed?" — the probe `DataVersionWatcher` runs on focus.
 *
 * `treat401AsAnswer` is not an optimisation: this runs on every page for the
 * whole session, so without it a session expiring in a parked tab would have
 * `apiFetch` fire `mashov:session-expired` and assign `window.location.href`,
 * and a BACKGROUND request would be what ejected the parent. It answers `null`
 * instead -- the same shape `getMeOrNull` uses, for the same reason -- and
 * their next real interaction gets the normal redirect.
 *
 * The 4s budget matches `getMeOrNull`'s: the probe must never be the slowest
 * thing on the page, and a timed-out probe is just "no answer yet".
 */
export async function fetchDataVersion(): Promise<DataVersion | null> {
  try {
    return await apiFetch<DataVersion>('/sync/data-version', {
      treat401AsAnswer: true,
      signal: AbortSignal.timeout(4000),
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

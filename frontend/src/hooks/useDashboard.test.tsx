import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearDataVersionBaseline,
  readDataVersionBaseline,
  writeDataVersionBaseline,
} from '@/lib/data-version-baseline';
import { DATA_VERSION_QUERY_KEY } from '@/lib/data-version-map';

let resolveSync: (() => void) | null = null;
const triggerSyncRefresh = vi.fn(
  () =>
    new Promise<void>((resolve) => {
      resolveSync = resolve;
    }),
);

vi.mock('@/api/sync', () => ({ triggerSyncRefresh: () => triggerSyncRefresh() }));
vi.mock('@/api/dashboard', () => ({ fetchDashboard: vi.fn() }));

const { useSyncRefresh } = await import('./useDashboard');

/**
 * Two independent consumers of the hook. The app mounts one sync trigger
 * today -- the profile menu's item -- but shared pending state is what keeps
 * that item honest across the menu's own unmount on close, and two live
 * consumers is the sharpest way to assert the sharing.
 */
const capture: Record<string, ReturnType<typeof useSyncRefresh> | undefined> = {};

function Consumer({ label }: { label: string }) {
  const sync = useSyncRefresh();
  capture[label] = sync;
  return (
    <button type="button" data-testid={label} disabled={sync.isPending} onClick={() => sync.mutate()}>
      {sync.isPending ? 'pending' : 'idle'}
    </button>
  );
}

function renderBoth() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <Consumer label="inline" />
        <Consumer label="menu" />
      </QueryClientProvider>,
    ),
  };
}

afterEach(() => {
  resolveSync = null;
  triggerSyncRefresh.mockClear();
});

describe('useSyncRefresh', () => {
  /**
   * A household sync is one fact, not one per button. Without a shared
   * mutation key each `useMutation` keeps its own `isPending`: a parent fires
   * a sync from the phone's overflow menu, rotates past `sm`, and the inline
   * button reads idle and enabled while the sync is still running -- so a
   * second concurrent sync is one tap away.
   */
  it('reports the same pending state to every consumer', async () => {
    renderBoth();

    expect(screen.getByTestId('inline').textContent).toBe('idle');
    expect(screen.getByTestId('menu').textContent).toBe('idle');

    act(() => {
      screen.getByTestId('menu').click();
    });

    // Both, not just the one that fired it.
    await waitFor(() => {
      expect(screen.getByTestId('menu').textContent).toBe('pending');
      expect(screen.getByTestId('inline').textContent).toBe('pending');
    });
    expect(screen.getByTestId('inline')).toHaveProperty('disabled', true);
  });

  /**
   * `{ ...mutation, isPending: shared }` would leave `status`, `isIdle` and
   * the rest describing only the local instance, so a consumer writing the
   * equivalent-looking `status === 'pending'` or `!isIdle` would quietly get
   * the un-shared answer and bring the double-sync back. The surface is narrow
   * on purpose: what is not exposed cannot disagree.
   */
  it('exposes no second, un-shared way to ask whether a sync is running', async () => {
    renderBoth();

    act(() => {
      screen.getByTestId('menu').click();
    });
    await waitFor(() => {
      expect(screen.getByTestId('inline').textContent).toBe('pending');
    });

    expect(Object.keys(capture.inline ?? {}).sort()).toEqual([
      'error',
      'isError',
      'isPending',
      'mutate',
      'mutateAsync',
      'reset',
    ]);
  });

  it('keeps a stable identity so it is safe in a dependency array', () => {
    renderBoth();
    const first = capture.inline;

    act(() => {
      screen.getByTestId('menu').click();
    });

    // Re-rendered, but only the pending flag changed -- not the object every
    // consumer's effects depend on.
    expect(capture.inline?.mutate).toBe(first?.mutate);
  });

  it('clears for every consumer once the sync finishes', async () => {
    renderBoth();

    act(() => {
      screen.getByTestId('menu').click();
    });
    await waitFor(() => {
      expect(screen.getByTestId('inline').textContent).toBe('pending');
    });

    await act(async () => {
      resolveSync?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId('inline').textContent).toBe('idle');
      expect(screen.getByTestId('menu').textContent).toBe('idle');
    });
  });

  it('does not fire a second sync while one is in flight', async () => {
    renderBoth();

    act(() => {
      screen.getByTestId('menu').click();
    });
    await waitFor(() => {
      expect(screen.getByTestId('inline').textContent).toBe('pending');
    });

    // The disabled attribute is what actually stops the second tap.
    act(() => {
      screen.getByTestId('inline').click();
    });

    expect(triggerSyncRefresh).toHaveBeenCalledTimes(1);
  });

  /**
   * The onSuccess list used to name three keys, one of which (`['feed']`) no
   * query had used since the feed page went away -- so a refresh that brought
   * in a new grade, notice or reply reported success over a cache it had not
   * touched. A parent pressed רענן נתונים and the grades tab did not change.
   */
  it('invalidates every household family after a refresh, not only the dashboard', async () => {
    const { client } = renderBoth();
    client.setQueryData(['dashboard'], { items: [] });
    client.setQueryData(['child-grades', 'guid-1'], { subjects: [] });
    client.setQueryData(['child-notices', 'guid-1'], { notices: [] });
    client.setQueryData(['children'], { data: [] });
    client.setQueryData(['conversations', 'all', null], { data: [] });
    client.setQueryData(['mail-summary'], { unread: 0 });
    client.setQueryData(['child', 'guid-1', 'releases'], { releases: [] });

    act(() => {
      screen.getByTestId('menu').click();
    });
    await waitFor(() => expect(screen.getByTestId('inline').textContent).toBe('pending'));
    await act(async () => {
      resolveSync?.();
    });
    await waitFor(() => expect(screen.getByTestId('inline').textContent).toBe('idle'));

    for (const key of [
      ['dashboard'],
      ['child-grades', 'guid-1'],
      ['child-notices', 'guid-1'],
      ['children'],
      ['conversations', 'all', null],
      ['mail-summary'],
      ['child', 'guid-1', 'releases'],
    ]) {
      expect(client.getQueryState(key)?.isInvalidated, key.join('/')).toBe(true);
    }
  });

  it('clears the data-version baseline so the probe does not re-invalidate the same sources', async () => {
    // Invalidating the probe's cache entry alone did the OPPOSITE: it made the
    // probe answer with the post-refresh version while the watcher still held
    // the pre-refresh one, so every family this `onSuccess` just refetched was
    // marked stale and refetched a second time. Clearing the baseline is what
    // makes that answer a baseline instead of a change.
    clearDataVersionBaseline();
    writeDataVersionBaseline({ version: 'v1-old', sources: { grades: '2026-11-29T08:00:00.000Z' } });
    const { client } = renderBoth();
    client.setQueryData(DATA_VERSION_QUERY_KEY, { version: 'v1-old', sources: {} });

    act(() => {
      screen.getByTestId('menu').click();
    });
    await waitFor(() => expect(screen.getByTestId('inline').textContent).toBe('pending'));
    await act(async () => {
      resolveSync?.();
    });

    await waitFor(() => expect(readDataVersionBaseline()).toBeNull());
    // Still refetched, so the cached version and `refreshing` flag are current
    // -- harmless now that its answer lands on no baseline.
    expect(client.getQueryState(DATA_VERSION_QUERY_KEY)?.isInvalidated).toBe(true);
  });

  it('leaves a query no source governs alone', async () => {
    const { client } = renderBoth();
    client.setQueryData(['schools'], [{ id: 's1' }]);

    act(() => {
      screen.getByTestId('menu').click();
    });
    await act(async () => {
      resolveSync?.();
    });
    await waitFor(() => expect(screen.getByTestId('inline').textContent).toBe('idle'));

    expect(client.getQueryState(['schools'])?.isInvalidated).toBe(false);
  });
});

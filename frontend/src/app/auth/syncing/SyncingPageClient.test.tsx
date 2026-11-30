import '@testing-library/jest-dom/vitest';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SyncingPageClient from './SyncingPageClient';

const replace = vi.fn();
let searchParams = new URLSearchParams('');
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace, back: vi.fn() }),
  useSearchParams: () => searchParams,
}));

const getSyncStatus = vi.fn();
const triggerSyncRefresh = vi.fn();
vi.mock('@/api/sync', () => ({
  getSyncStatus: (...args: unknown[]) => getSyncStatus(...args),
  triggerSyncRefresh: (...args: unknown[]) => triggerSyncRefresh(...args),
}));

const invalidateAllHouseholdContent = vi.fn(() => Promise.resolve());
vi.mock('@/lib/query-invalidation', () => ({
  invalidateAllHouseholdContent: () => invalidateAllHouseholdContent(),
}));

/** A status payload that keeps the screen waiting. */
function running() {
  return { phase: 'running', done: false, tasksTotal: 8, tasksSettled: 2 };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <SyncingPageClient />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  searchParams = new URLSearchParams('');
  getSyncStatus.mockResolvedValue(running());
  triggerSyncRefresh.mockReturnValue(new Promise<void>(() => undefined));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SyncingPageClient', () => {
  /**
   * This screen is where a first login's data arrives, and it used to
   * invalidate nothing at all before replacing the route. The destination then
   * rendered whatever the cache already held -- which on the add-school path
   * is the household BEFORE the new school.
   *
   * All three exits are covered, not just the happy one, because the two
   * unhappy exits fire precisely when a source failed: the runs most likely to
   * leave the cache disagreeing with the database.
   */
  it('invalidates household content when the refresh request resolves', async () => {
    triggerSyncRefresh.mockResolvedValue(undefined);
    renderPage();

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));

    expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1);
  });

  it('invalidates household content when the status endpoint reports it done', async () => {
    getSyncStatus.mockResolvedValue({ ...running(), phase: 'partial', done: true });
    renderPage();

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));

    expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1);
  });

  it('invalidates household content when the hard cap gives up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    searchParams = new URLSearchParams('hardCapMs=1000');
    renderPage();

    await act(async () => {
      vi.advanceTimersByTime(1500);
    });

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1);
  });

  it('invalidates exactly once however many exits race', async () => {
    // `leave()` is the single-shot funnel; `navigatedRef` is what guarantees
    // the once. Putting the invalidation anywhere else would make it fire per
    // exit, and miss the exits that have no status payload behind them.
    triggerSyncRefresh.mockResolvedValue(undefined);
    getSyncStatus.mockResolvedValue({ ...running(), done: true });
    renderPage();

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    await act(async () => {
      await Promise.resolve();
    });

    expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1);
  });

  it('sends a linked school to the children screen, still invalidating once', async () => {
    searchParams = new URLSearchParams('schoolId=conn-1');
    triggerSyncRefresh.mockResolvedValue(undefined);
    renderPage();

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/children'));

    expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1);
  });

  it('invalidates nothing while the sync is still running', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByTestId('syncing-progress-text')).toBeInTheDocument());

    expect(invalidateAllHouseholdContent).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});

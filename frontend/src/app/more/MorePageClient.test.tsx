import '@testing-library/jest-dom/vitest';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '@/types/api';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

// The page is a dashboard of nine hooks. Only the sync poll matters here, so
// the rest answer with the emptiest shape each consumer tolerates.
let syncStatus: SyncStatus | undefined;
vi.mock('@/hooks/useSettings', () => ({
  useSourceHealth: () => ({ data: { sources: [] }, isLoading: false, isError: false }),
  useProfile: () => ({ data: [] }),
  useSyncStatus: () => ({ data: syncStatus, isError: false }),
}));
vi.mock('@/hooks/useDashboard', () => ({
  useSyncRefresh: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    reset: vi.fn(),
    isError: false,
    error: null,
    isPending: false,
  }),
}));
vi.mock('@/hooks/useSchoolLinks', () => ({ useSchoolLinks: () => ({ data: [] }) }));
vi.mock('@/hooks/useChildren', () => ({ useChildren: () => ({ data: { data: [] } }) }));
vi.mock('@/hooks/useDigestRecipients', () => ({
  useDigestRecipients: () => ({ data: [] }),
  useUpdateDigestRecipient: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useTelegramLink', () => ({
  useDisconnectTelegram: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useAuth', () => ({ useMe: () => ({ data: { id: 'u1', schools: [] } }) }));
vi.mock('@/hooks/useSelectedChild', () => ({
  useSelectedChild: () => ({ selectedChildGuid: null, setSelectedChildGuid: vi.fn() }),
}));
vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/api/schoolLinks', () => ({
  deleteAllSchoolLinks: vi.fn(),
  deleteSchoolLink: vi.fn(),
}));
vi.mock('@/api/auth', () => ({ signOut: vi.fn() }));

const invalidateAllHouseholdContent = vi.fn(() => Promise.resolve());
const invalidateHouseholdScopedQueries = vi.fn();
vi.mock('@/lib/query-invalidation', () => ({
  invalidateAllHouseholdContent: () => invalidateAllHouseholdContent(),
  invalidateHouseholdScopedQueries: () => invalidateHouseholdScopedQueries(),
}));

const { default: MorePageClient } = await import('./MorePageClient');

function phase(value: SyncStatus['phase']): SyncStatus {
  return { phase: value, done: value !== 'running' } as SyncStatus;
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MorePageClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  syncStatus = undefined;
});

describe('MorePageClient sync settling', () => {
  /**
   * Needed ALONGSIDE `useSyncRefresh`'s own onSuccess for the reason this file
   * already documents: `POST /sync/refresh` returns once the work is queued,
   * so the poll outlives the mutation. A sync started from the header menu
   * finishes while this page is the only thing watching.
   */
  it('invalidates household content when the sync poll leaves the running phase', async () => {
    syncStatus = phase('running');
    const { rerender } = renderPage();
    expect(invalidateAllHouseholdContent).not.toHaveBeenCalled();

    syncStatus = phase('success');
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MorePageClient />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1));
  });

  it('invalidates household content when the phase ends in partial rather than idle', async () => {
    // `SyncStatusPhase` can settle on `success`, `partial`, `failed` or
    // `unknown`. Triggering on "became idle" would miss all four -- and
    // `partial` is the one where a source failed, so the cache is most likely
    // to disagree with the database.
    syncStatus = phase('running');
    const { rerender } = renderPage();

    syncStatus = phase('partial');
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MorePageClient />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1));
  });

  it('invalidates nothing when the page mounts with no sync in flight', async () => {
    syncStatus = phase('idle');
    renderPage();

    await waitFor(() => expect(screen.getByTestId('more-page')).toBeInTheDocument());

    expect(invalidateAllHouseholdContent).not.toHaveBeenCalled();
  });

  it('invalidates once per sync, not once per poll after it settles', async () => {
    syncStatus = phase('running');
    const { rerender } = renderPage();

    for (const next of ['success', 'success', 'idle'] as const) {
      syncStatus = phase(next);
      rerender(
        <QueryClientProvider client={new QueryClient()}>
          <MorePageClient />
        </QueryClientProvider>,
      );
    }

    await waitFor(() => expect(invalidateAllHouseholdContent).toHaveBeenCalledTimes(1));
  });
});

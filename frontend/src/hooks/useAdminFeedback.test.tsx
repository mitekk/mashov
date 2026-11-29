import React from 'react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchAdminFeedback = vi.fn();
const fetchAdminFeedbackDetail = vi.fn();
vi.mock('@/api/adminFeedback', () => ({
  fetchAdminFeedback: (...args: unknown[]) => fetchAdminFeedback(...args),
  fetchAdminFeedbackDetail: (...args: unknown[]) => fetchAdminFeedbackDetail(...args),
  respondToAdminFeedback: vi.fn(),
}));

const { useAdminFeedbackList, useAdminFeedbackDetail } = await import('./useAdminFeedback');

function Consumer({ mode }: { mode: 'list' | 'detail' }) {
  if (mode === 'list') {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useAdminFeedbackList('all', 1);
  } else {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useAdminFeedbackDetail('report-1');
  }
  return null;
}

function renderHook(mode: 'list' | 'detail') {
  const client = new QueryClient({
    // The real app's global default, which is what this suite is about.
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Consumer mode={mode} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  focusManager.setFocused(undefined);
  fetchAdminFeedback.mockResolvedValue({
    data: [],
    pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
  });
  fetchAdminFeedbackDetail.mockResolvedValue({ data: { id: 'report-1' } });
});

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});

/**
 * The admin surface is the one place `DataVersionWatcher` cannot help.
 *
 * Both roots are in `UNVERSIONED_QUERY_ROOTS` -- nothing Mashov syncs writes
 * these rows, parents do, through our own API -- so no source timestamp will
 * ever move and the probe will never invalidate them. With the global
 * `refetchOnWindowFocus` now `false`, these two hooks have to ask for focus
 * revalidation themselves or an operator with the queue parked in a tab reads
 * stale rows until they navigate.
 */
describe('admin feedback queries', () => {
  it('refetches the queue when the operator comes back to the tab', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderHook('list');
    await waitFor(() => expect(fetchAdminFeedback).toHaveBeenCalledTimes(1));

    await act(async () => {
      // Past the 15s staleTime: a fresh query is never refetched on focus.
      vi.advanceTimersByTime(20_000);
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await Promise.resolve();
    });

    await waitFor(() => expect(fetchAdminFeedback).toHaveBeenCalledTimes(2));
  });

  it('refetches one report when the operator comes back to the tab', async () => {
    renderHook('detail');
    await waitFor(() => expect(fetchAdminFeedbackDetail).toHaveBeenCalledTimes(1));

    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await Promise.resolve();
    });

    await waitFor(() => expect(fetchAdminFeedbackDetail).toHaveBeenCalledTimes(2));
  });
});

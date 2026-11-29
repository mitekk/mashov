import React from 'react';
import { QueryClient, QueryClientProvider, focusManager, useQuery } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/client';
import { SOURCE_QUERY_FAMILIES, DATA_VERSION_QUERY_KEY } from '@/lib/data-version-map';
import type { DataVersion } from '@/types/api';

const apiFetch = vi.fn();
vi.mock('@/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/api/client')>('@/api/client');
  return { ...actual, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const push = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace, back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));

const { useDataVersionWatcher, DATA_VERSION_THROTTLE_MS } = await import('./useDataVersion');

function answer(sources: Record<string, string | null>, version: string): DataVersion {
  return { sources, version, refreshing: false, connectionCount: 1 };
}

const T0 = '2026-11-29T08:00:00.000Z';
const T1 = '2026-11-29T09:00:00.000Z';

function Watcher() {
  useDataVersionWatcher();
  return null;
}

/** Counts every refetch of one content family, so "nothing moved" is provable. */
function counters(client: QueryClient) {
  const calls: Record<string, number> = {};
  const register = (key: readonly unknown[], name: string) => {
    client.setQueryDefaults(key, {
      queryFn: () => {
        calls[name] = (calls[name] ?? 0) + 1;
        return Promise.resolve({ name });
      },
      staleTime: 0,
    });
  };
  register(['child-grades'], 'grades');
  register(['child-notices'], 'notices');
  register(['conversations'], 'conversations');
  return { calls, register };
}

function Content({ keys }: { keys: ReadonlyArray<readonly unknown[]> }) {
  for (const key of keys) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useQuery({ queryKey: key });
  }
  return null;
}

/**
 * Flush React's effects.
 *
 * `waitFor` alone proves the request happened, not that the component
 * re-rendered and the watcher's baseline effect ran. Without this, the next
 * `act` batches the first answer's render together with the second answer's,
 * the watcher only ever sees the second, and the test asserts nothing. That is
 * a harness artifact -- two probe answers are 30 seconds apart in the app --
 * but it is exactly the kind of artifact that makes a green test meaningless.
 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

/** A session in the cache is what `enabled` gates on. */
function withSession(client: QueryClient): QueryClient {
  client.setQueryData(['me'], { id: 'u1', name: 'parent' });
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  focusManager.setFocused(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});

describe('useDataVersionWatcher', () => {
  it('issues no request when no session is cached', async () => {
    // The recorded AppHeader hazard: anything that fetches app-wide can take a
    // 401 on an auth page and hard-redirect the parent mid-journey. The gate is
    // a cache READ (`queryFn: skipToken` against ['me']), so it issues nothing
    // itself and can never be the thing that 401s.
    const client = makeClient();
    render(
      <QueryClientProvider client={client}>
        <Watcher />
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('records the first answer as a baseline without invalidating anything', async () => {
    // The post-login case is covered by `resetSessionCache`, so there is no
    // reason to refetch the world on every cold page load.
    apiFetch.mockResolvedValue(answer({ grades: T0 }, 'v1-aaa'));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });

    expect(calls.grades).toBe(1); // its own mount, not an invalidation
  });

  it('invalidates only the grades family when the grades timestamp changes', async () => {
    apiFetch
      .mockResolvedValueOnce(answer({ grades: T0, message_board: T0 }, 'v1-aaa'))
      .mockResolvedValueOnce(answer({ grades: T1, message_board: T0 }, 'v1-bbb'));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1'], ['child-notices', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(calls.notices).toBe(1));
    await settle();

    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });

    // Named from the table, not from a literal, so the test and the map cannot
    // drift apart.
    expect(SOURCE_QUERY_FAMILIES.grades).toEqual(['child-grades']);
    await waitFor(() => expect(calls.grades).toBe(2));
    expect(calls.notices).toBe(1);
  });

  it('invalidates the conversation, conversations and mail-summary families when mail_inbox moves', async () => {
    apiFetch
      .mockResolvedValueOnce(answer({ mail_inbox: T0 }, 'v1-aaa'))
      .mockResolvedValueOnce(answer({ mail_inbox: T1 }, 'v1-bbb'));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['conversations', 'all', null], ['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(calls.conversations).toBe(1));
    await settle();

    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });

    expect(SOURCE_QUERY_FAMILIES.mail_inbox).toEqual([
      'conversations',
      'conversation',
      'mail-summary',
    ]);
    await waitFor(() => expect(calls.conversations).toBe(2));
    expect(calls.grades).toBe(1);
  });

  it('does not refetch content when the version is unchanged', async () => {
    apiFetch.mockResolvedValue(answer({ grades: T0 }, 'v1-aaa'));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(calls.grades).toBe(1));
    await settle();

    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });

    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(calls.grades).toBe(1);
  });

  it('skips a focus refetch while the probe is still fresh', async () => {
    // `staleTime` IS the throttle: TanStack will not refetch a fresh query on
    // focus, so there are no hand-rolled listeners or timestamps anywhere.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    apiFetch.mockResolvedValue(answer({ grades: T0 }, 'v1-aaa'));
    const client = withSession(makeClient());

    render(
      <QueryClientProvider client={client}>
        <Watcher />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        await Promise.resolve();
      });
    }

    expect(apiFetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(DATA_VERSION_THROTTLE_MS + 1_000);
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await Promise.resolve();
    });

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2));
  });

  it('asks the API layer to treat a 401 as an answer', async () => {
    // Asserting on the OPTIONS is the only way to prove the redirect is
    // suppressed, rather than merely that the hook survived.
    apiFetch.mockResolvedValue(answer({ grades: T0 }, 'v1-aaa'));
    const client = withSession(makeClient());

    render(
      <QueryClientProvider client={client}>
        <Watcher />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    expect(apiFetch).toHaveBeenCalledWith(
      '/sync/data-version',
      expect.objectContaining({ treat401AsAnswer: true }),
    );
  });

  it('does not redirect to sign-in when the probe answers 401', async () => {
    const expired = vi.fn();
    window.addEventListener('mashov:session-expired', expired);
    const href = window.location.href;
    apiFetch.mockRejectedValue(new ApiError(401, 'unauthorized', { error: { code: 'X' } }));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });

    expect(expired).not.toHaveBeenCalled();
    expect(window.location.href).toBe(href);
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(calls.grades).toBe(1);
    window.removeEventListener('mashov:session-expired', expired);
  });

  it('invalidates nothing when the probe fails outright', async () => {
    apiFetch.mockRejectedValue(new Error('network down'));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });

    expect(calls.grades).toBe(1);
  });

  it('does not retry a failed probe', async () => {
    // Overriding the global `retry: 2`: two retries triple the cost of a blip
    // and delay the useful answer, and the next focus retries anyway.
    apiFetch.mockRejectedValue(new Error('network down'));
    const client = withSession(makeClient());

    render(
      <QueryClientProvider client={client}>
        <Watcher />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('ignores the unavailable sentinel rather than treating it as a change', async () => {
    apiFetch
      .mockResolvedValueOnce(answer({ grades: T0 }, 'v1-aaa'))
      .mockResolvedValueOnce(answer({}, 'v1-unavailable'));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(calls.grades).toBe(1));
    await settle();

    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });

    expect(calls.grades).toBe(1);
  });

  it('still applies the next real answer after an unavailable one', async () => {
    apiFetch
      .mockResolvedValueOnce(answer({ grades: T0 }, 'v1-aaa'))
      .mockResolvedValueOnce(answer({}, 'v1-unavailable'))
      .mockResolvedValueOnce(answer({ grades: T1 }, 'v1-ccc'));
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(calls.grades).toBe(1));
    await settle();

    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });
    await settle();
    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });

    await waitFor(() => expect(calls.grades).toBe(2));
  });

  it('invalidates the aggregates on any version change', async () => {
    apiFetch
      .mockResolvedValueOnce(answer({ grades: T0 }, 'v1-aaa'))
      .mockResolvedValueOnce(answer({ grades: T1 }, 'v1-bbb'));
    const client = withSession(makeClient());
    client.setQueryData(['dashboard'], { items: [] });
    client.setQueryData(['source-health'], { sources: [] });

    render(
      <QueryClientProvider client={client}>
        <Watcher />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    await settle();

    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });

    await waitFor(() => {
      expect(client.getQueryState(['dashboard'])?.isInvalidated).toBe(true);
      expect(client.getQueryState(['source-health'])?.isInvalidated).toBe(true);
    });
  });

  it('ignores an answer that is not a data version at all', async () => {
    // What a catch-all route interception, an offline page or a confused proxy
    // can hand this path. Diffing a missing `sources` would throw inside an
    // effect and take the app down over a background probe.
    apiFetch
      .mockResolvedValueOnce(answer({ grades: T0 }, 'v1-aaa'))
      .mockResolvedValueOnce({ data: [], pagination: { page: 1 } } as unknown as DataVersion);
    const client = withSession(makeClient());
    const { calls } = counters(client);

    render(
      <QueryClientProvider client={client}>
        <Watcher />
        <Content keys={[['child-grades', 'g1']]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(calls.grades).toBe(1));
    await settle();

    await act(async () => {
      await client.refetchQueries({ queryKey: DATA_VERSION_QUERY_KEY });
    });

    expect(calls.grades).toBe(1);
  });
});

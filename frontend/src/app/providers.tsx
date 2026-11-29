'use client';

import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DataVersionWatcher } from '@/components/layout/DataVersionWatcher';
import { SelectedChildProvider } from '@/hooks/useSelectedChild';
import { ThemeProvider } from '@/hooks/useTheme';

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 2,
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
        /**
         * `DataVersionWatcher` is the ONLY focus-driven revalidation path.
         *
         * This default used to be `true`, and it was inert only by accident:
         * every query happens to carry a `staleTime`, and TanStack skips a
         * focus refetch of a query that is still fresh. The next hook written
         * without one would have silently become a second, untargeted
         * revalidation path racing the probe -- N content requests per tab
         * switch, which is the storm those staleTimes exist to prevent.
         *
         * `false` here with `true` on the probe alone makes that an invariant
         * rather than a convention, and `providers.test.tsx` asserts the
         * string appears in exactly one file. See ADR-0048.
         */
        refetchOnWindowFocus: false,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined;

function getQueryClient(): QueryClient {
  if (typeof window === 'undefined') {
    return makeQueryClient();
  }
  if (!browserQueryClient) {
    browserQueryClient = makeQueryClient();
  }
  return browserQueryClient;
}

interface ProvidersProps {
  children: React.ReactNode;
}

export default function Providers({ children }: ProvidersProps) {
  const queryClient = getQueryClient();

  return (
    <QueryClientProvider client={queryClient}>
      {/*
        Renders null. Mounted here, outside ThemeProvider and
        SelectedChildProvider, so nothing in the chain can unmount it -- and
        NOT in AppShell, which eight page clients render and which remounts on
        every navigation. See DataVersionWatcher's own docblock.
      */}
      <DataVersionWatcher />
      <ThemeProvider>
        <SelectedChildProvider>
          {children}
        </SelectedChildProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

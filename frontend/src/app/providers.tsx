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
         * Focus revalidation is opt-in, and `DataVersionWatcher` is the path
         * for everything a sync writes.
         *
         * This default used to be `true`, which made every query with a short
         * `staleTime` a second, untargeted revalidation path -- N content
         * requests per tab switch, which is the storm the per-query staleTimes
         * exist to prevent, and a race against the probe for the same data.
         *
         * `false` here turns that into a decision each hook has to make, and
         * `providers.test.tsx` holds the allow-list of hooks that opted back
         * in, each for a reason the probe cannot cover. Note that the default
         * was NOT inert before: `admin-feedback-detail` and `conversation` are
         * `staleTime: 0`, so they really were refetching on focus. The admin
         * hooks therefore ask for it explicitly now. See ADR-0048.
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

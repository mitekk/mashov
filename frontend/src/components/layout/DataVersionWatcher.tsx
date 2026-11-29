'use client';

import { useDataVersionWatcher } from '@/hooks/useDataVersion';

/**
 * Renders nothing; exists so the watcher has a mount point.
 *
 * Mounted in `providers.tsx` directly inside `QueryClientProvider` and
 * OUTSIDE `ThemeProvider`/`SelectedChildProvider`, so nothing in the chain can
 * unmount it. Not in `AppShell`: that is rendered by eight separate page
 * clients and remounts on every navigation, which would reset the watcher's
 * baseline ref and silently drop a change that landed mid-navigation -- and it
 * is absent from `/more/telegram`, `/auth/*` and the add-school flow, which
 * use `CenteredShell`. Not in `AppHeader` either; see the hazard note in
 * `useDataVersion.ts`.
 *
 * `Providers` is the sound mount point precisely because it never unmounts for
 * the SPA session, and the hook's own session gate is what makes it safe on
 * the auth pages it also wraps.
 */
export function DataVersionWatcher(): null {
  useDataVersionWatcher();
  return null;
}

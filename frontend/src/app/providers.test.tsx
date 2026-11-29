import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const watcherMounts = vi.fn();
vi.mock('@/components/layout/DataVersionWatcher', () => ({
  DataVersionWatcher: () => {
    watcherMounts();
    return null;
  },
}));

// jsdom has no `matchMedia`, and `ThemeProvider` reads it on mount. Stubbed
// rather than mocked away, because the point of the first test below is that
// the watcher mounts with the REAL provider chain around it.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }),
});

const { default: Providers } = await import('./providers');

const SRC = resolve('src');

function sourceFiles(dir: string = SRC): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.test\.tsx?$/.test(entry.name)) continue;
    out.push(full);
  }
  return out;
}

describe('Providers', () => {
  it('mounts the version watcher once, above the page tree', () => {
    // Above the page tree on purpose: `AppShell` is rendered by eight separate
    // page clients and remounts on every navigation, which would reset the
    // watcher's baseline ref and silently drop a change that landed
    // mid-navigation.
    render(
      <Providers>
        <div data-testid="page" />
      </Providers>,
    );

    expect(watcherMounts).toHaveBeenCalledTimes(1);
  });

  it('leaves window-focus revalidation to the probe, except where the probe cannot reach', () => {
    // An allow-list, not a single file, and not a convention: a hook may opt
    // back in only if `DataVersionWatcher` genuinely cannot revalidate it,
    // and the list is what forces that case to be argued rather than assumed.
    //
    // `useDataVersion` is the probe itself. `useAdminFeedback`'s two roots are
    // in `UNVERSIONED_QUERY_ROOTS`: nothing a sync writes touches those rows,
    // so no source timestamp will ever move for them.
    //
    // Why the list exists at all: the global default used to be `true`, and
    // the reason it looked harmless was wrong. It was not that every query
    // carried a long `staleTime` -- `admin-feedback-detail` and `conversation`
    // are `staleTime: 0` -- but that the three queries it did reach were ones
    // where refetching on focus was wanted. Flipping the default without this
    // list silently took that behaviour away from the admin surface.
    const ALLOWED = ['hooks/useAdminFeedback.ts', 'hooks/useDataVersion.ts'];

    const offenders = sourceFiles()
      .filter((file) => readFileSync(file, 'utf8').includes('refetchOnWindowFocus: true'))
      .map((file) => relative(SRC, file))
      .sort();

    expect(offenders).toEqual(ALLOWED);
  });

  it('turns the global focus default off', () => {
    const text = readFileSync(join(SRC, 'app/providers.tsx'), 'utf8');

    expect(text).toContain('refetchOnWindowFocus: false');
  });
});

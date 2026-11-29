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

  it('leaves window-focus revalidation to the probe alone', () => {
    // The invariant, not a convention: `refetchOnWindowFocus: true` may appear
    // in exactly ONE file. The global default was `true` and inert only by
    // accident -- every query happened to carry a `staleTime` -- so the next
    // hook written without one would have become a second, untargeted
    // revalidation path racing the probe.
    const offenders = sourceFiles()
      .filter((file) => readFileSync(file, 'utf8').includes('refetchOnWindowFocus: true'))
      .map((file) => relative(SRC, file));

    expect(offenders).toEqual(['hooks/useDataVersion.ts']);
  });

  it('turns the global focus default off', () => {
    const text = readFileSync(join(SRC, 'app/providers.tsx'), 'utf8');

    expect(text).toContain('refetchOnWindowFocus: false');
  });
});

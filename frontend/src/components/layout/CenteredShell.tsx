import React from 'react';
import { cn } from '@/lib/utils';

interface CenteredShellProps {
  children: React.ReactNode;
  /**
   * `center` centres the panel in the viewport (sign-in, syncing).
   * `top` pins it near the top, for pages whose first element is a back button
   * that should sit where a header would.
   */
  align?: 'center' | 'top';
  /** Extra classes for the panel, e.g. a route that earns more width at `lg`. */
  panelClassName?: string;
  className?: string;
  'data-testid'?: string;
}

/**
 * The single-panel page shell for the four routes that deliberately bypass
 * `AppShell`: sign-in, syncing, Telegram setup and add-school. Each of them
 * had its own copy of `min-h-dvh … max-w-sm`, which meant shell-level fixes
 * (the notch inset, the desktop width) had to be made four times or not at all.
 *
 * `place-items-center` on a grid rather than `flex items-center justify-center`:
 * a grid child taller than the viewport stays scrollable, where a centred flex
 * child gets its overflow clipped above the fold.
 *
 * THE PANEL IS THE `<main>`. A scan reported these pages as missing a skip
 * link; the deeper problem was that they had no `main` landmark at all, because
 * the panel was a bare `<div>` and these four routes never go through
 * `AppShell`. "Jump to main content" had nothing to jump to -- for a screen
 * reader that is the finding, and the missing link was only its symptom.
 * Rendering the panel itself as the landmark fixes all four routes at once and
 * needs no per-page change.
 */
export function CenteredShell({
  children,
  align = 'center',
  panelClassName,
  className,
  'data-testid': testId,
}: CenteredShellProps) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'grid min-h-dvh bg-background px-4 pb-8 pt-safe',
        align === 'center' ? 'place-items-center' : 'items-start justify-center',
        className,
      )}
    >
      {/* FIRST CHILD, because a skip link that is not the first focusable
          element is not a skip link. Same label, same testid and the same
          `.skip-link` rule as AppShell, so tabbing into either shell behaves
          identically. On a page with no navigation it skips nothing -- WCAG
          2.4.1 only asks for one where repeated blocks exist -- but it costs
          nothing and keeps the two shells from diverging. */}
      <a href="#main" className="skip-link" data-testid="skip-to-main">
        דילוג לתוכן הראשי
      </a>
      {/*
        The notch inset lives on the wrapper and the visual top space on the
        panel, never both on the wrapper: `.pt-safe` is a custom utility
        emitted after Tailwind's own, so a sibling `pt-6` would lose to it and
        the top-aligned variant would have no top space at all on desktop.
      */}
      <main
        id="main"
        tabIndex={-1}
        data-shell-panel=""
        className={cn(
          'w-full max-w-sm md:max-w-md',
          align === 'top' && 'pt-6',
          panelClassName,
        )}
      >
        {children}
      </main>
    </div>
  );
}

import React from 'react';
import { FreshnessBar } from './FreshnessBar';
import { AppNav } from './AppNav';
import { AppHeader } from './AppHeader';

interface AppShellProps {
  children: React.ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  return (
    // `pt-safe` is NOT here any more: it lives on `AppHeader`, which is
    // `sticky top-0` and so parks at the viewport top under the notch, where
    // padding on this wrapper -- above it in the flow -- does nothing. That is
    // safe because `AppHeader` never returns null, unlike the `UserHeader` it
    // replaced.
    //
    // `lg:ps-rail` is the side rail's gutter. Logical, so under RTL the gutter
    // sits on the right -- the same edge the rail moves to.
    <div className="flex min-h-dvh flex-col lg:ps-rail">
      {/* FIRST CHILD, deliberately. `AppHeader` renders a child switcher and a
          menu trigger ahead of `<main>`, so without this a keyboard user tabs
          through the same chrome on every page before reaching the content. A
          skip link placed after the thing it skips is decoration.

          `.skip-link` (globals.css, @layer components) keeps it
          `position: fixed` and parked off the top of the viewport by a
          transform until it takes focus -- so it is out of the flow in both
          states, costs no space while hidden and pushes nothing when shown.
          Moved by transform rather than `display`/`visibility`, which would
          drop it out of the focus order it exists to be in. Logical insets,
          like everything else here, so it lands on the right edge under RTL. */}
      <a href="#main" className="skip-link" data-testid="skip-to-main">
        דילוג לתוכן הראשי
      </a>
      <AppHeader />
      {/* BELOW the header, and deliberately not sticky: it scrolls away under
          it, and the header has no geometry to keep in sync with it.

          Ordering is the whole point. `pt-safe` lives on the header, which is
          `sticky top-0` and so parks at the viewport top under the notch.
          Anything rendered ABOVE it in the flow either takes the notch itself
          -- `StaleIndicator` renders a real banner in the `degraded` and
          `stale` states, which would land under the status bar -- or carries a
          second copy of the inset, which on an iPhone shows up as a ~47px
          blank strip inside the header. Putting the header first leaves it the
          single owner of the inset and the topmost chrome in every state. */}
      <FreshnessBar />
      {/*
        No `overflow-y-auto` here. It made `<main>` a second scroller inside a
        `min-h-dvh` flex column that `body` already scrolls, so `pb-nav` padded
        the inner one and the last card could still sit under the fixed bar.
      */}
      {/* `id` is the skip link's target above. `tabIndex={-1}` is what makes
          the jump actually move focus: without it the browser scrolls to the
          anchor but leaves focus on the link, so the next Tab returns to the
          header and the skip has achieved nothing for a keyboard user. */}
      <main id="main" tabIndex={-1} className="flex-1 pb-nav">
        <div className="relative isolate">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-primary/6 to-transparent" />
          {children}
        </div>
      </main>
      <AppNav />
    </div>
  );
}

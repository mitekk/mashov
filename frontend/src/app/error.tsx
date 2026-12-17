'use client';

import { CenteredShell } from '@/components/layout/CenteredShell';

/**
 * The route-tree error boundary.
 *
 * `.claude/rules/frontend.md` requires every route to be wrapped in a React
 * `ErrorBoundary`, and the app had none -- `find` turned up no `error.tsx`
 * anywhere. A render error in any page therefore threw past the entire tree and
 * left the parent on Next's default error screen: English, LTR, no retry, and
 * no route back into the app.
 *
 * `'use client'` is mandatory, not stylistic: Next only treats a client
 * component as an error boundary, because `reset` is a callback it hands across
 * the boundary.
 *
 * SCOPE. This catches the route tree, which is every page. Root-layout render
 * failures need `global-error.tsx` and are deliberately out of scope -- that
 * file replaces `<html>` and `<body>` wholesale, so it cannot use the shell,
 * the fonts or the theme bootstrap, and it is a different piece of work.
 */
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <CenteredShell data-testid="error-boundary-page">
      <div className="card-base px-6 py-10 text-center">
        <h1
          data-testid="error-boundary-title"
          className="mb-2 text-lg font-semibold text-foreground"
        >
          אירעה שגיאה
        </h1>
        {/*
          OUR message, never `error.message`. A thrown Error can carry a DB
          string, an internal path or an upstream payload, and putting it on
          screen is how that ends up in a screenshot in a support thread.
          `.claude/rules/security.md` forbids it, and there is nothing in it a
          parent could act on anyway.
        */}
        <p className="mb-6 text-sm text-muted-foreground">
          משהו השתבש בטעינת הדף. אפשר לנסות שוב.
        </p>
        {/*
          `reset()` and not `location.reload()`: it re-renders the failed
          segment and keeps the client cache, so a transient error costs one
          render. A reload discards TanStack Query's data and makes the parent
          sit through a full refetch just to learn whether it was transient.
        */}
        <button
          type="button"
          onClick={reset}
          data-testid="error-boundary-retry"
          className="tap-target w-full rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          נסה שנית
        </button>
        {/*
          Next replaces a server error's message with an opaque digest in
          production, and the digest is the only handle anyone has on the
          matching line in the container log. It identifies nothing by itself.
          Absent for a client-side throw, hence the guard.
        */}
        {error.digest && (
          <p
            data-testid="error-boundary-digest"
            className="mt-4 font-mono text-xs text-muted-foreground/70"
          >
            {error.digest}
          </p>
        )}
      </div>
    </CenteredShell>
  );
}

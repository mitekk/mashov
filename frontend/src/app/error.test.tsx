import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { default: ErrorBoundary } = await import('./error');

/**
 * The route-tree error boundary the app has never had.
 *
 * `.claude/rules/frontend.md` requires every route to be wrapped in one, and
 * `find` turned up no `error.tsx` anywhere: a render error in any page threw
 * past the whole tree and left the parent on Next's default error screen, in
 * English, with no way back.
 *
 * `global-error.tsx` -- root-layout failures -- is deliberately not covered
 * here; this boundary catches the route tree, which is every page.
 */
describe('ErrorBoundary', () => {
  const error = Object.assign(new Error('boom'), { digest: 'abc123' });

  it('speaks Hebrew and does not show the parent a stack trace', () => {
    // `.claude/rules/security.md`: never expose internal details. The message
    // is ours, not the exception's -- a thrown Error can carry a DB string or a
    // file path, and `error.message` on screen is how that reaches a screenshot.
    render(<ErrorBoundary error={error} reset={() => {}} />);

    expect(screen.getByTestId('error-boundary-title').textContent).toContain('שגיאה');
    expect(screen.queryByText(/boom/)).toBeNull();
  });

  it('offers a retry that calls reset, not a reload', () => {
    // `reset()` re-renders the segment and keeps the client cache; a reload
    // throws away TanStack Query's data and makes the parent wait for a full
    // refetch to find out whether the error was transient.
    const reset = vi.fn();
    render(<ErrorBoundary error={error} reset={reset} />);

    screen.getByTestId('error-boundary-retry').click();

    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('shows the digest, the only handle support has on the server-side log', () => {
    // Next replaces a server error's message with an opaque digest in
    // production. Printing it is what lets someone correlate "I saw an error"
    // with the line in the container log; it leaks nothing by itself.
    render(<ErrorBoundary error={error} reset={() => {}} />);

    expect(screen.getByTestId('error-boundary-digest').textContent).toContain('abc123');
  });

  it('survives an error with no digest, which is what a client-side throw gives', () => {
    render(<ErrorBoundary error={new Error('boom')} reset={() => {}} />);

    expect(screen.queryByTestId('error-boundary-digest')).toBeNull();
  });
});

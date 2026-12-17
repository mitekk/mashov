import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { default: NotFound } = await import('./not-found');

/**
 * The 404 a signed-in parent gets on a dead link.
 *
 * A scan reported "no real 404" and the reported cause was wrong: anonymous
 * `/x` answers 307 to sign-in, so the 200 the scanner saw is a gate artifact,
 * not a missing page. The real gap was that the app had no `not-found.tsx`
 * anywhere -- so a signed-in parent following a stale link got Next's built-in
 * English 404 inside an RTL Hebrew app.
 */
describe('NotFound', () => {
  it('speaks Hebrew, because the parent reading it does', () => {
    render(<NotFound />);

    expect(screen.getByTestId('not-found-title').textContent).toContain('לא נמצא');
  });

  it('offers a way back, so the page is not a dead end', () => {
    // The one thing a 404 has to do. Without it the parent's only route out is
    // the browser's back button, and a 404 reached from a Telegram deep link
    // has no back entry to use.
    render(<NotFound />);

    const home = screen.getByTestId('not-found-home-link');
    expect(home.getAttribute('href')).toBe('/home');
  });

  it('renders inside the centred shell, so it carries the main landmark', () => {
    // Not cosmetic: CenteredShell is what gives this page its `<main id="main">`
    // and its skip link. A hand-rolled wrapper here would reintroduce the exact
    // missing-landmark finding the shell was just changed to close.
    render(<NotFound />);

    expect(screen.getByRole('main').id).toBe('main');
    expect(screen.getByTestId('skip-to-main')).not.toBeNull();
  });
});

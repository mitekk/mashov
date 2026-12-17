import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const { CenteredShell } = await import('./CenteredShell');

describe('CenteredShell', () => {
  it('renders its children inside the panel', () => {
    render(
      <CenteredShell>
        <p>שלום</p>
      </CenteredShell>,
    );

    expect(screen.getByText('שלום')).not.toBeNull();
  });

  it('passes a testid through to the outer element, where the e2e suite looks for it', () => {
    render(
      <CenteredShell data-testid="telegram-setup-page">
        <p>שלום</p>
      </CenteredShell>,
    );

    const shell = screen.getByTestId('telegram-setup-page');
    expect(shell.className).toContain('min-h-dvh');
  });

  it('pads for the notch at every alignment', () => {
    // display: standalone means the status bar overlays the page, and these
    // four routes bypass AppShell -- so the padding has to come from here.
    const { container: centred } = render(<CenteredShell align="center">x</CenteredShell>);
    const { container: top } = render(<CenteredShell align="top">x</CenteredShell>);

    expect(centred.firstElementChild?.className).toContain('pt-safe');
    expect(top.firstElementChild?.className).toContain('pt-safe');
  });

  it('asks for centring by default', () => {
    // Class-string only: jsdom computes no layout, so the actual centring
    // is not observable here.
    const { container } = render(<CenteredShell>x</CenteredShell>);

    expect(container.firstElementChild?.className).toContain('place-items-center');
  });

  it('pins the panel to the top when asked, for pages with a back button', () => {
    const { container } = render(<CenteredShell align="top">x</CenteredShell>);

    expect(container.firstElementChild?.className).not.toContain('place-items-center');
  });

  it('carries both the phone cap and its md widening', () => {
    const { container } = render(<CenteredShell>x</CenteredShell>);
    const panel = container.querySelector('[data-shell-panel]');

    expect(panel?.className).toContain('max-w-sm');
    expect(panel?.className).toContain('md:max-w-md');
  });

  it('renders the panel as the page’s main landmark', () => {
    // THE REAL FINDING behind the "missing skip link" the scan reported. Round
    // one gave `AppShell` a skip link pointing at its `<main id="main">`, but
    // these four routes bypass AppShell entirely -- sign-in, syncing, Telegram
    // setup and add-school -- and this shell rendered the panel as a bare
    // `<div>`. They had no `main` landmark AT ALL, which is the thing a screen
    // reader's "jump to main content" command looks for, not just no link to
    // one. A skip link whose href target does not exist is worse than none.
    render(
      <CenteredShell>
        <p>שלום</p>
      </CenteredShell>,
    );

    const main = screen.getByRole('main');
    expect(main.id).toBe('main');
    // Focusable only by script, so the skip link can move focus there without
    // putting the whole panel in the tab order.
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(main.textContent).toContain('שלום');
  });

  it('keeps the panel hook the existing tests and styles select on', () => {
    // `data-shell-panel` survives the element change: it is how the width and
    // padding assertions above find the panel, and swapping div -> main must
    // not quietly break them.
    const { container } = render(<CenteredShell>x</CenteredShell>);

    expect(container.querySelector('main[data-shell-panel]')).not.toBeNull();
  });

  it('offers a skip link to that landmark, the same one AppShell uses', () => {
    // Same label, same testid, same `.skip-link` rule as AppShell, so the two
    // shells behave identically for someone who tabs into either. On a page with
    // no navigation this link skips nothing -- WCAG 2.4.1 only requires one
    // where repeated blocks exist -- but it costs nothing, it is what a scanner
    // looks for, and it means the pattern does not differ between shells.
    render(<CenteredShell>x</CenteredShell>);

    const skip = screen.getByTestId('skip-to-main');
    expect(skip.getAttribute('href')).toBe('#main');
    expect(skip.textContent).toBe('דילוג לתוכן הראשי');
  });

  it('puts the skip link first, where the first Tab reaches it', () => {
    // A skip link that is not the first focusable element is not a skip link.
    const { container } = render(<CenteredShell>x</CenteredShell>);

    expect(container.firstElementChild?.firstElementChild).toBe(
      screen.getByTestId('skip-to-main'),
    );
  });

  it('lets a route widen the panel itself', () => {
    const { container } = render(<CenteredShell panelClassName="lg:max-w-4xl">x</CenteredShell>);

    expect(container.querySelector('[data-shell-panel]')?.className).toContain('lg:max-w-4xl');
  });
});

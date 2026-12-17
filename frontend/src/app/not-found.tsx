import Link from 'next/link';
import { CenteredShell } from '@/components/layout/CenteredShell';

/**
 * The 404 a signed-in parent gets on a dead link.
 *
 * WHY THIS EXISTS, AND WHY NOT FOR THE REASON REPORTED. A scan reported "no
 * real 404" against this app, and the cause it named is wrong: an anonymous
 * request to `/x` is answered 307 to `/auth/sign-in` by `middleware.ts`, and the
 * sign-in page answers 200 -- so the status the scanner measured is a gate
 * artifact, not a missing page, and it will still be measured after this.
 *
 * The real gap was behind the gate. There was no `not-found.tsx` anywhere in
 * the tree, so a signed-in parent following a stale link -- a Telegram deep
 * link to a message since deleted, a bookmark from before a route moved -- got
 * Next's built-in error page: English, LTR, inside an RTL Hebrew app, with no
 * way back. Next serves this file with a genuine 404 for an unmatched route.
 *
 * On `CenteredShell` rather than its own markup, so it inherits the
 * `<main id="main">` landmark and the skip link the shell now renders. A
 * hand-rolled wrapper would reintroduce the missing-landmark finding the shell
 * was just changed to close.
 */
export default function NotFound() {
  return (
    <CenteredShell data-testid="not-found-page">
      <div className="card-base px-6 py-10 text-center">
        <p className="mb-2 text-5xl font-bold text-primary/30" aria-hidden="true">
          404
        </p>
        <h1 data-testid="not-found-title" className="mb-2 text-lg font-semibold text-foreground">
          הדף לא נמצא
        </h1>
        <p className="mb-6 text-sm text-muted-foreground">
          ייתכן שהקישור ישן, או שהפריט כבר נמחק.
        </p>
        {/* The one thing a 404 owes the reader. A parent who arrived from a
            Telegram deep link has no back entry to return to, so the browser's
            back button is not a way out. */}
        <Link
          href="/home"
          data-testid="not-found-home-link"
          className="tap-target block w-full rounded-xl bg-primary px-4 py-2.5 text-center text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          חזרה לדף הבית
        </Link>
      </div>
    </CenteredShell>
  );
}

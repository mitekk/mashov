import type { Request, Response } from 'express';
import { noStore } from './cache-control.middleware';

/**
 * Why this is a test and not a one-liner taken on trust.
 *
 * The finding this closes is invisible to an external scanner, because the
 * scanner cannot authenticate. `GET /api/v1/auth/schools` answered with an
 * `ETag` and NO `Cache-Control` at all -- and a response with a validator and
 * no freshness directive is storable. Every authenticated endpoint behaved the
 * same way, which means a child's grades, homework, behaviour records and
 * private messages could sit in the browser's on-disk cache on a shared device.
 *
 * `helmet()` does not set `Cache-Control`; nothing else in the backend did
 * either, bar one explicit call on `GET /sync/data-version`. So the guarantee rests
 * entirely on this middleware being registered and setting the right token --
 * exactly the two things below.
 */

function fakeRes(): Response & { headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader(name: string, value: string) {
      headers[name] = value;
      return this;
    },
  } as unknown as Response & { headers: Record<string, string> };
}

describe('noStore', () => {
  it('sends no-store, the only token that keeps the response out of the disk cache', () => {
    // NOT `no-cache` and NOT `private`, and the difference is the whole point:
    // `no-cache` permits storage and only forces revalidation, so the bytes
    // still land on disk; `private` bars shared caches and says nothing about
    // the browser's own. Only `no-store` forbids writing it down.
    const res = fakeRes();

    noStore({} as Request, res, () => {});

    expect(res.headers['Cache-Control']).toBe('no-store');
  });

  it('calls next, so it cannot be the thing that hangs every request', () => {
    const next = jest.fn();

    noStore({} as Request, fakeRes(), next);

    expect(next).toHaveBeenCalledTimes(1);
  });

  it('sets the header before next runs, so a handler can still override it', () => {
    // Registration order matters: this runs early (right after helmet, before
    // the global prefix) precisely so that a route with a real reason to be
    // cacheable can call res.setHeader itself and win. If the header were set
    // after next(), a handler's own value would be clobbered instead.
    const res = fakeRes();
    let valueWhenNextRan: string | undefined;

    noStore({} as Request, res, () => {
      valueWhenNextRan = res.headers['Cache-Control'];
    });

    expect(valueWhenNextRan).toBe('no-store');
  });
});

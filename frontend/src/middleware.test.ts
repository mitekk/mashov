import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';

import { middleware } from './middleware';

/**
 * The gate answers BEFORE the proxy route, so the backend's `no-store` never
 * exists to be copied.
 *
 * ADR-0050 puts `no-store` on every API response, and `main.ts` delivers that
 * for everything the backend answers. But an unauthenticated `/api/*` request
 * never reaches the backend: this middleware returns its own 401 and the
 * request stops here. Measured on production after the round-2 deploy --
 * `mashov-api.mitya.dev/api/v1/sync/data-version` carried `cache-control:
 * no-store`, the same path through `mashov.mitya.dev` carried none, and the
 * absent `etag` was the tell that no upstream response was involved.
 *
 * The whole e2e suite is blind to this branch by construction: every project
 * in `playwright.config.ts` sets `userAgent: 'mashov-e2e-browser'` and
 * `x-mashov-e2e-auth-bypass: 1`, so every e2e request takes the bypass above
 * this code. These tests reach the function directly, which is the only layer
 * that can see it.
 */
function apiRequest(path: string): NextRequest {
  return new NextRequest(new URL(path, 'https://mashov.mitya.dev'));
}

describe('middleware — Cache-Control on self-generated responses', () => {
  it('sends no-store on the 401 it returns for an unauthenticated API call', () => {
    const response = middleware(apiRequest('/api/v1/sync/data-version'));

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('sends no-store on the sign-in redirect it returns for a page', () => {
    const response = middleware(apiRequest('/children/abc/grades'));

    expect(response.status).toBe(307);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('leaves the response alone on a public path, so next.config still governs it', () => {
    const response = middleware(apiRequest('/auth/sign-in'));

    expect(response.headers.get('cache-control')).toBeNull();
  });
});

import { DataVersionService, baseSourceOf, digestOf } from './data-version.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RedisService } from '../redis/redis.service';
import { RefreshProgressService, STALE_RUNNING_MS } from './refresh-progress.service';
import type { RefreshEnvelope, RefreshReadResult } from './refresh-progress.service';
import { SOURCE_POLICY } from './source-policy';

/**
 * The real staleness rule, not a copy of it, following
 * `sync.controller.spec.ts`: a reimplemented `isStale` in a mock would keep
 * passing if the production comparison were inverted.
 */
const realProgress = new RefreshProgressService({
  get: jest.fn(),
  set: jest.fn(),
} as unknown as RedisService);

interface Row {
  source: string;
  _max: { endedAt: Date | null };
}

function row(source: string, iso: string): Row {
  return { source, _max: { endedAt: new Date(iso) } };
}

function envelope(overrides: Partial<RefreshEnvelope> = {}): RefreshEnvelope {
  const now = new Date().toISOString();
  return {
    refreshId: 'refresh-1',
    connectionId: 'conn-1',
    phase: 'running',
    startedAt: now,
    endedAt: null,
    updatedAt: now,
    tasksTotal: 8,
    tasksSettled: 0,
    tasksFailed: 0,
    currentTask: null,
    tasks: [],
    ...overrides,
  };
}

function makeService(
  options: {
    rows?: Row[];
    groupBy?: jest.Mock;
    read?: RefreshReadResult | ((connectionId: string) => RefreshReadResult);
    cache?: Map<string, string>;
    get?: jest.Mock;
    set?: jest.Mock;
  } = {},
) {
  const groupBy = options.groupBy ?? jest.fn().mockResolvedValue(options.rows ?? []);
  // Only `syncRun.groupBy` exists. Anything else -- a freshness read, a
  // per-student guid lookup -- is a hard failure, because the whole claim of
  // this endpoint is that it costs one indexed query.
  const prisma = { syncRun: { groupBy } } as unknown as PrismaService;

  const store = options.cache ?? new Map<string, string>();
  const get = options.get ?? jest.fn((key: string) => Promise.resolve(store.get(key) ?? null));
  const set =
    options.set ??
    jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    });
  const redis = { get, set } as unknown as RedisService;

  const read = options.read ?? ({ ok: false, reason: 'missing' } as RefreshReadResult);
  const refreshProgress = {
    read: jest.fn((connectionId: string) =>
      Promise.resolve(typeof read === 'function' ? read(connectionId) : read),
    ),
    isStale: jest.fn((env: RefreshEnvelope, now?: Date) => realProgress.isStale(env, now)),
  } as unknown as RefreshProgressService;

  return {
    service: new DataVersionService(prisma, redis, refreshProgress),
    groupBy,
    get,
    set,
    refreshProgress,
    store,
  };
}

describe('baseSourceOf', () => {
  it('folds a per-student run key onto its base source', () => {
    expect(baseSourceOf('grades:4d0f-guid')).toBe('grades');
    expect(baseSourceOf('homework:4d0f-guid')).toBe('homework');
  });

  it('folds a per-connection run key onto its base source', () => {
    expect(baseSourceOf('mail_counts:conn-1')).toBe('mail_counts');
  });

  it('folds a per-school-code run key onto its base source', () => {
    expect(baseSourceOf('bells:540175')).toBe('bells');
  });

  it('keeps the one camelCase source name exactly as it is written', () => {
    // `schoolActivities` is the single outlier in the table, and rows already
    // carry it. Normalising case here would silently stop matching them.
    expect(baseSourceOf('schoolActivities:user-1')).toBe('schoolActivities');
    expect(baseSourceOf('schoolActivities')).toBe('schoolActivities');
  });

  it('ignores a history: backfill key', () => {
    // ADR-0025: a backfill is not a live source, and reporting one would make
    // the version move for data no page reads.
    expect(baseSourceOf('history:grades:guid')).toBeNull();
    expect(baseSourceOf('history:homework')).toBeNull();
  });

  it('ignores a run key whose base source has no policy', () => {
    // A retired source must not emit a key the client has no mapping for.
    expect(baseSourceOf('notifications')).toBeNull();
    expect(baseSourceOf('something_new:guid')).toBeNull();
  });
});

describe('digestOf', () => {
  it('is stable for the same map whatever order it was built in', () => {
    const a = digestOf({ grades: '2026-11-29T08:00:00.000Z', homework: '2026-11-29T09:00:00.000Z' });
    const b = digestOf({ homework: '2026-11-29T09:00:00.000Z', grades: '2026-11-29T08:00:00.000Z' });

    expect(a).toBe(b);
  });

  it('moves when any source advances', () => {
    const before = digestOf({ grades: '2026-11-29T08:00:00.000Z' });
    const after = digestOf({ grades: '2026-11-29T08:00:01.000Z' });

    expect(after).not.toBe(before);
  });

  it('carries a format prefix, so a future shape cannot collide with this one', () => {
    expect(digestOf({ grades: '2026-11-29T08:00:00.000Z' })).toMatch(/^v1-[0-9a-f]{16}$/);
  });
});

describe('DataVersionService', () => {
  it('folds per-student run keys into one base source entry', async () => {
    const { service } = makeService({
      rows: [row('grades:guid-a', '2026-11-29T08:00:00.000Z'), row('grades:guid-b', '2026-11-29T07:00:00.000Z')],
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(Object.keys(result.sources)).toEqual(['grades']);
  });

  it('reports the newest success when two children synced at different times', async () => {
    const { service } = makeService({
      rows: [row('grades:guid-a', '2026-11-29T07:00:00.000Z'), row('grades:guid-b', '2026-11-29T09:30:00.000Z')],
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources.grades).toBe('2026-11-29T09:30:00.000Z');
  });

  it('ignores history: backfill keys', async () => {
    const { service } = makeService({
      rows: [row('history:grades:guid-a', '2026-11-29T09:00:00.000Z')],
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources).toEqual({});
  });

  it('ignores a run key whose base source has no policy', async () => {
    const { service } = makeService({ rows: [row('notifications', '2026-11-29T09:00:00.000Z')] });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources).toEqual({});
  });

  it('omits a source that has never succeeded', async () => {
    const { service } = makeService({ rows: [row('grades:guid-a', '2026-11-29T08:00:00.000Z')] });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources.message_board).toBeUndefined();
  });

  it('omits a row whose max endedAt is null', async () => {
    const { service } = makeService({
      rows: [{ source: 'grades:guid-a', _max: { endedAt: null } }],
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources).toEqual({});
  });

  it("excludes another household's connections", async () => {
    const { service, groupBy } = makeService({ rows: [] });

    await service.forConnections('user-1', ['conn-1', 'conn-2'], 'all');

    const where = groupBy.mock.calls[0][0].where;
    expect(where.status).toBe('success');
    expect(where.OR).toEqual([
      { householdConnectionId: { in: ['conn-1', 'conn-2'] } },
      { householdConnectionId: null },
    ]);
  });

  it('admits runs with a null householdConnectionId', async () => {
    // The branch-wide NULL rule: a cron-written run carries no connection, and
    // leaving it out would make every scheduled sync invisible to the probe.
    const { service, groupBy } = makeService({ rows: [] });

    await service.forConnections('user-1', ['conn-1'], 'all');

    expect(groupBy.mock.calls[0][0].where.OR).toContainEqual({ householdConnectionId: null });
  });

  it('returns the same version for an unchanged run set, and a new one when any source advances', async () => {
    const first = await makeService({
      rows: [row('grades:guid-a', '2026-11-29T08:00:00.000Z')],
    }).service.forConnections('user-1', ['conn-1'], 'all');
    const same = await makeService({
      rows: [row('grades:guid-b', '2026-11-29T08:00:00.000Z')],
    }).service.forConnections('user-1', ['conn-1'], 'all');
    const moved = await makeService({
      rows: [row('grades:guid-a', '2026-11-29T08:00:05.000Z')],
    }).service.forConnections('user-1', ['conn-1'], 'all');

    expect(same.version).toBe(first.version);
    expect(moved.version).not.toBe(first.version);
  });

  it('reports no sources and a stable sentinel version when the query throws', async () => {
    // A sentinel, NOT the empty map's own digest: a database hiccup must not
    // look like "every source was deleted" and trigger a client-wide
    // invalidation storm. Stable, so repeated failures do not thrash either.
    const groupBy = jest.fn().mockRejectedValue(new Error('connection terminated'));
    const { service } = makeService({ groupBy });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources).toEqual({});
    expect(result.version).toBe('v1-unavailable');
    expect(result.version).not.toBe(digestOf({}));
  });

  it('reports the number of connections it covered', async () => {
    // Separate services, so the 5s cache cannot answer the second call: one
    // (userId, scopeKey) pair always covers the same connection set, and the
    // cache is keyed on exactly that pair.
    const none = await makeService({ rows: [] }).service.forConnections('user-1', [], 'all');
    const two = await makeService({ rows: [] }).service.forConnections('user-2', ['a', 'b'], 'all');

    expect(none.connectionCount).toBe(0);
    expect(two.connectionCount).toBe(2);
  });

  it('issues one query per request and nothing else', async () => {
    // The cheapness guarantee, as a test. `computeContentFreshness` and
    // `getAllSourceHealth` are the two expensive readers of the same table;
    // reaching for either would show up here as a second prisma access, since
    // the mock has no other property at all.
    const { service, groupBy } = makeService({ rows: [row('grades:g', '2026-11-29T08:00:00.000Z')] });

    await service.forConnections('user-1', ['conn-1', 'conn-2'], 'all');

    expect(groupBy).toHaveBeenCalledTimes(1);
  });

  it('reports refreshing while an envelope is running and fresh', async () => {
    const { service } = makeService({ rows: [], read: { ok: true, envelope: envelope() } });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.refreshing).toBe(true);
  });

  it('does not report refreshing for a stale running envelope', async () => {
    // Whoever owned it is gone; `/sync/status` would call this `stale`. Telling
    // the client to keep polling forever is the one thing worse than missing a
    // refresh.
    const abandoned = new Date(Date.now() - STALE_RUNNING_MS - 1_000).toISOString();
    const { service } = makeService({
      rows: [],
      read: { ok: true, envelope: envelope({ updatedAt: abandoned }) },
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.refreshing).toBe(false);
  });

  it('does not report refreshing for a settled envelope', async () => {
    const { service } = makeService({
      rows: [],
      read: { ok: true, envelope: envelope({ phase: 'partial', endedAt: new Date().toISOString() }) },
    });

    expect((await service.forConnections('user-1', ['conn-1'], 'all')).refreshing).toBe(false);
  });

  it('reports refreshing when any one school of several is still running', async () => {
    const { service } = makeService({
      rows: [],
      read: (connectionId) =>
        connectionId === 'conn-2'
          ? { ok: true, envelope: envelope({ connectionId: 'conn-2' }) }
          : { ok: false, reason: 'missing' },
    });

    expect((await service.forConnections('user-1', ['conn-1', 'conn-2'], 'all')).refreshing).toBe(
      true,
    );
  });

  it('degrades to not refreshing when the envelope cannot be read', async () => {
    const { service } = makeService({ rows: [], read: { ok: false, reason: 'unavailable' } });

    expect((await service.forConnections('user-1', ['conn-1'], 'all')).refreshing).toBe(false);
  });

  it('never reports a student guid in any key', async () => {
    // The privacy assertion, written against the policy table so it cannot
    // rot. Granularity is base source precisely because the NULL rule above
    // admits cron runs from every household into this read.
    const known = new Set(SOURCE_POLICY.map((policy) => policy.source));
    const { service } = makeService({
      rows: [
        row('grades:guid-a', '2026-11-29T08:00:00.000Z'),
        row('homework:other-households-child', '2026-11-29T08:00:00.000Z'),
        row('mail_counts:conn-9', '2026-11-29T08:00:00.000Z'),
      ],
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    for (const key of Object.keys(result.sources)) {
      expect(known.has(key)).toBe(true);
    }
  });
});

describe('DataVersionService cache', () => {
  it('serves a cached body within the cache window', async () => {
    const store = new Map<string, string>();
    const first = makeService({ rows: [row('grades:g', '2026-11-29T08:00:00.000Z')], cache: store });
    const before = await first.service.forConnections('user-1', ['conn-1'], 'all');

    // A fresh service over the SAME redis, so only the cache can carry the
    // answer across: its own prisma would return nothing.
    const second = makeService({ rows: [], cache: store });
    const after = await second.service.forConnections('user-1', ['conn-1'], 'all');

    expect(after).toEqual(before);
    expect(second.groupBy).not.toHaveBeenCalled();
  });

  it('keys the cache separately per caller and per schoolId', async () => {
    const store = new Map<string, string>();
    const { service, set } = makeService({ rows: [], cache: store });

    await service.forConnections('user-1', ['conn-1'], 'all');
    await service.forConnections('user-1', ['conn-1'], 'conn-1');
    await service.forConnections('user-2', ['conn-9'], 'all');

    expect(set.mock.calls.map((call) => call[0])).toEqual([
      'sync:dataversion:user-1:all',
      'sync:dataversion:user-1:conn-1',
      'sync:dataversion:user-2:all',
    ]);
  });

  it('computes live when the cache read throws', async () => {
    const get = jest.fn().mockRejectedValue(new Error('redis gone'));
    const { service, groupBy } = makeService({
      rows: [row('grades:g', '2026-11-29T08:00:00.000Z')],
      get,
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources.grades).toBe('2026-11-29T08:00:00.000Z');
    expect(groupBy).toHaveBeenCalledTimes(1);
  });

  it('does not fail when the cache write throws', async () => {
    const set = jest.fn().mockRejectedValue(new Error('redis gone'));
    const { service } = makeService({ rows: [row('grades:g', '2026-11-29T08:00:00.000Z')], set });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources.grades).toBe('2026-11-29T08:00:00.000Z');
  });

  it('ignores a cached body it cannot parse', async () => {
    const store = new Map<string, string>([['sync:dataversion:user-1:all', 'not json']]);
    const { service, groupBy } = makeService({
      rows: [row('grades:g', '2026-11-29T08:00:00.000Z')],
      cache: store,
    });

    const result = await service.forConnections('user-1', ['conn-1'], 'all');

    expect(result.sources.grades).toBe('2026-11-29T08:00:00.000Z');
    expect(groupBy).toHaveBeenCalledTimes(1);
  });

  it('does not cache an unavailable answer', async () => {
    // Caching the sentinel would hold a hiccup on screen for the whole window
    // even after the database came back.
    const groupBy = jest.fn().mockRejectedValue(new Error('connection terminated'));
    const { service, set } = makeService({ groupBy });

    await service.forConnections('user-1', ['conn-1'], 'all');

    expect(set).not.toHaveBeenCalled();
  });
});

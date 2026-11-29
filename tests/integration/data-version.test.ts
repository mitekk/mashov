/**
 * `GET /api/v1/sync/data-version`'s source map, against real Postgres.
 *
 * Two things make this an integration test rather than a unit one. The read is
 * a `groupBy … _max(endedAt)` over `sync_run` with the branch-wide NULL rule
 * in its `WHERE`, so a real query planner is what proves the shape works at
 * all; and the household-isolation claim -- that one parent's version cannot
 * move because another parent's school synced -- is only reachable with two
 * users' connections in the same table.
 *
 * Its own seed and cleanup, following `source-health-connection-scope`: that
 * file's cleanup keys on its own `schoolCode` list and would leave these rows
 * behind.
 */

import { PrismaClient } from '../../backend/node_modules/@prisma/client';
import {
  DataVersionService,
  UNAVAILABLE_VERSION,
} from '../../backend/src/sync/data-version.service';
import type { PrismaService } from '../../backend/src/prisma/prisma.service';
import type { RedisService } from '../../backend/src/redis/redis.service';
import type { RefreshProgressService } from '../../backend/src/sync/refresh-progress.service';
import { sourcesForSet } from '../../backend/src/sync/source-policy';

const SEMEL_A = 663301;
const SEMEL_B = 663302;
const SEMEL_C = 663303;
const SEMELS = [SEMEL_A, SEMEL_B, SEMEL_C];
const YEAR = 2027;

const USER_A = 'dv-user-a';
const USER_B = 'dv-user-b';
/** Owns the one test that WRITES a run; see that test for why it is alone. */
const USER_C = 'dv-user-c';
const ALL_USERS = [USER_A, USER_B, USER_C];

const CONN_A = 'dv-conn-a';
/** USER_A's second school: the version must move when EITHER of them syncs. */
const CONN_A2 = 'dv-conn-a2';
const CONN_B = 'dv-conn-b';
const CONN_C = 'dv-conn-c';

const GUID_A = 'dv-guid-a';
const GUID_A2 = 'dv-guid-second';
const GUID_C = 'dv-guid-mover';

/** Every run key this file writes, so cleanup keys on a list, not a prefix. */
const RUN_SOURCES = [
  `grades:${GUID_A}`,
  `grades:${GUID_A2}`,
  `homework:${GUID_A}`,
  `message_board:${GUID_A}`,
  `message_board:${GUID_C}`,
  `grades:${GUID_C}`,
  'mail_counts',
  `mail_counts:${CONN_A}`,
  'bells',
  `history:2025:grades:${GUID_A}`,
  'notifications',
];

const MINUTE = 60_000;

describe('data-version over real sync_run rows', () => {
  let prisma: PrismaClient;
  let service: DataVersionService;

  /**
   * No Redis in this suite: the 5-second cache would answer the second read of
   * every pair below and the assertions would be about the cache, not the
   * query. A `get` that always misses and a `set` that discards is exactly the
   * degraded mode the service is built to tolerate.
   */
  const redis = {
    get: async () => null,
    set: async () => undefined,
  } as unknown as RedisService;

  const refreshProgress = {
    read: async () => ({ ok: false, reason: 'missing' as const }),
    isStale: () => false,
  } as unknown as RefreshProgressService;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    await prisma.$connect();
    service = new DataVersionService(
      prisma as unknown as PrismaService,
      redis,
      refreshProgress,
    );
    await seed();
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  async function cleanup(): Promise<void> {
    await prisma.syncRun.deleteMany({ where: { source: { in: RUN_SOURCES } } });
    await prisma.studentConnection.deleteMany({
      where: { studentGuid: { in: [GUID_A, GUID_A2, GUID_C] } },
    });
    await prisma.student.deleteMany({
      where: { studentGuid: { in: [GUID_A, GUID_A2, GUID_C] } },
    });
    await prisma.householdConnection.deleteMany({ where: { schoolCode: { in: SEMELS } } });
    await prisma.appUser.deleteMany({ where: { id: { in: ALL_USERS } } });
  }

  async function run(
    source: string,
    status: 'success' | 'failed',
    minutesAgo: number,
    householdConnectionId: string | null,
  ): Promise<Date> {
    const endedAt = new Date(Date.now() - minutesAgo * MINUTE);
    await prisma.syncRun.create({
      data: {
        source,
        status,
        startedAt: new Date(endedAt.getTime() - 5_000),
        endedAt,
        householdConnectionId,
      },
    });
    return endedAt;
  }

  async function seed(): Promise<void> {
    await cleanup();

    for (const [id, semel] of [
      [USER_A, SEMEL_A],
      [USER_B, SEMEL_B],
      [USER_C, SEMEL_C],
    ] as Array<[string, number]>) {
      await prisma.appUser.create({
        data: {
          id,
          mashovUserId: `upstream-${id}`,
          username: id,
          displayName: id,
          semel,
        },
      });
    }

    for (const [id, userId, schoolCode] of [
      [CONN_A, USER_A, SEMEL_A],
      [CONN_A2, USER_A, SEMEL_B],
      [CONN_B, USER_B, SEMEL_B],
      [CONN_C, USER_C, SEMEL_C],
    ] as Array<[string, string, number]>) {
      await prisma.householdConnection.create({
        data: {
          id,
          userId,
          username: id,
          schoolCode,
          schoolYear: YEAR,
          encryptedPassword: `enc-${id}`,
          schoolName: `בית ספר ${schoolCode}`,
          active: true,
          lastLoginAt: new Date(),
        },
      });
    }

    // USER_A's own rows: two children, one per connection.
    await run(`grades:${GUID_A}`, 'success', 60, CONN_A);
    await run(`grades:${GUID_A2}`, 'success', 30, CONN_A2);
    await run(`homework:${GUID_A}`, 'success', 90, CONN_A);
    // A failure is not a sync: it must not advance the version.
    await run(`message_board:${GUID_A}`, 'failed', 5, CONN_A);
    // A cron-written run, which carries no connection at all.
    await run('bells', 'success', 120, null);
    // Noise that must be folded or ignored.
    await run(`mail_counts:${CONN_A}`, 'success', 45, CONN_A);
    await run(`history:2025:grades:${GUID_A}`, 'success', 1, CONN_A);
    await run('notifications', 'success', 1, CONN_A);
    // USER_B's row, at the same school as USER_A's second connection.
    await run(`grades:${GUID_A2}`, 'success', 1, CONN_B);
    // USER_C starts with one row, so the version-moves test has a `before`.
    await run(`grades:${GUID_C}`, 'success', 20, CONN_C);
  }

  it('reports one entry per base source, never a student guid', async () => {
    const result = await service.forConnections(USER_A, [CONN_A, CONN_A2], 'all');

    const known = new Set(sourcesForSet('full').map((policy) => policy.source));
    for (const key of Object.keys(result.sources)) {
      expect(known.has(key)).toBe(true);
    }
    // Containment, not equality: the branch-wide NULL rule means an unscoped
    // cron row written by any other suite sharing this database is legitimately
    // visible here. What must hold is that every key is a BASE source name.
    expect(Object.keys(result.sources)).toEqual(
      expect.arrayContaining(['bells', 'grades', 'homework', 'mail_counts']),
    );
    expect(Object.keys(result.sources)).not.toContain('message_board');
  });

  it('takes the newest successful run across a household\'s children', async () => {
    const result = await service.forConnections(USER_A, [CONN_A, CONN_A2], 'all');

    // The 30-minutes-ago run on CONN_A2, not the 60-minutes-ago one on CONN_A.
    const grades = new Date(result.sources.grades).getTime();
    const homework = new Date(result.sources.homework).getTime();
    expect(grades).toBeGreaterThan(homework);
  });

  it('omits a source whose only run failed', async () => {
    const result = await service.forConnections(USER_A, [CONN_A, CONN_A2], 'all');

    expect(result.sources.message_board).toBeUndefined();
  });

  it('admits a cron run that carries no connection', async () => {
    const result = await service.forConnections(USER_A, [CONN_A], 'all');

    expect(result.sources.bells).toBeDefined();
  });

  it('ignores a history: backfill row', async () => {
    const result = await service.forConnections(USER_A, [CONN_A], 'all');

    // The backfill is the newest row in the table by a wide margin; if it
    // leaked in, `grades` would carry its timestamp.
    expect(Object.keys(result.sources)).not.toContain('history');
    const grades = Date.now() - new Date(result.sources.grades).getTime();
    expect(grades).toBeGreaterThan(10 * MINUTE);
  });

  it('returns the same version for two consecutive reads with no new run', async () => {
    const first = await service.forConnections(USER_A, [CONN_A, CONN_A2], 'all');
    const second = await service.forConnections(USER_A, [CONN_A, CONN_A2], 'all');

    expect(second.version).toBe(first.version);
    expect(second.version).not.toBe(UNAVAILABLE_VERSION);
  });

  it('changes its version after a newer successful run lands', async () => {
    // On USER_C's own connection, not USER_A's. This is the only test here
    // that writes, and writing into the shared household made the suite
    // order-dependent: the very first test asserts that `message_board` is
    // absent for USER_A (its only seeded run failed), which this write would
    // falsify for any test that ran after it.
    const before = await service.forConnections(USER_C, [CONN_C], 'all');

    await run(`message_board:${GUID_C}`, 'success', 0, CONN_C);
    const after = await service.forConnections(USER_C, [CONN_C], 'all');

    expect(after.version).not.toBe(before.version);
    // The run this test just wrote, not an unscoped cron row some other suite
    // left in the table -- which the NULL rule would also make visible here.
    expect(Date.now() - new Date(after.sources.message_board).getTime())
      .toBeLessThan(MINUTE);
  });

  it("does not move for another household's connection-scoped run", async () => {
    // USER_B's `grades` run is the newest in the table. It is scoped to CONN_B
    // and must be invisible to USER_A -- the whole point of passing the
    // caller's own connection ids rather than reading the table wholesale.
    const result = await service.forConnections(USER_A, [CONN_A, CONN_A2], 'all');

    const newest = Date.now() - new Date(result.sources.grades).getTime();
    expect(newest).toBeGreaterThan(10 * MINUTE);
  });

  it('answers a household with no connection at all, rather than failing', async () => {
    const result = await service.forConnections('dv-nobody', [], 'all');

    expect(result.connectionCount).toBe(0);
    expect(result.version).not.toBe(UNAVAILABLE_VERSION);
    // Only unscoped cron rows are visible without a connection -- and in
    // particular none of USER_A's or USER_B's connection-scoped ones.
    expect(Object.keys(result.sources)).toContain('bells');
    expect(Object.keys(result.sources)).not.toContain('homework');
  });
});

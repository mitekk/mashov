import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { RefreshProgressService } from './refresh-progress.service';
import { policyForSource } from './source-policy';

/**
 * "Has anything changed?", answered in one indexed query.
 *
 * The client caches content for 60s-30min, which is right for load and wrong
 * for a parent coming back to a tab. Lowering those lifetimes can only trade
 * staleness against load; asking the server what has actually moved removes
 * the trade. `sync_run` already records, per source, when it last succeeded,
 * so the question is cheap -- refetching everything on the chance that it did
 * is not. See ADR-0048.
 *
 * ## Granularity is base source, and the reason is privacy
 *
 * Run keys are per-student (`grades:<guid>`) and per-connection
 * (`mail_counts:<connId>`). They are folded to the base source before anything
 * leaves this service, because the read below admits cron-written runs
 * (`householdConnectionId = null`) into every household's answer -- the
 * branch-wide NULL rule -- so a raw per-student map would carry OTHER
 * households' guids. `SettingsService.studentGuidsIn` contains that by
 * intersecting against `student_connection`, which costs a query per request
 * and defeats the whole point of this endpoint. Base source reports no guids
 * at all, and the client loses nothing: invalidating `['child-grades']`
 * refetches only the mounted child's query.
 */

/** ISO-8601 UTC per BASE source. A source with no successful run is absent. */
export type DataVersionMap = Record<string, string>;

export interface DataVersionResult {
  sources: DataVersionMap;
  /** `v1-<16 hex>` — short, stable, order-independent digest of `sources`. */
  version: string;
  /** A hint only. `GET /sync/status` stays the authority on phase/progress. */
  refreshing: boolean;
  /** Connections the map covers. 0 = no linked school (not an error). */
  connectionCount: number;
}

/**
 * Returned instead of a digest when the read failed.
 *
 * Deliberately not `digestOf({})`: an empty map has its own perfectly valid
 * digest, and returning it would make a database hiccup look like "every
 * source was deleted" -- which the client answers with a full invalidation.
 * A sentinel the client knows to ignore is stable too, so repeated failures
 * do not thrash.
 */
export const UNAVAILABLE_VERSION = 'v1-unavailable';

export const DATA_VERSION_CACHE_PREFIX = 'sync:dataversion:';

/**
 * Long enough to collapse the burst of N tabs refocusing at once into one
 * database round trip, short enough to be below perceptible staleness. It also
 * caps one user at ~12 reads a minute even against the endpoint's throttle. A
 * 5-second-stale `refreshing` hint is harmless.
 */
export const DATA_VERSION_CACHE_SECONDS = 5;

/**
 * `grades:<guid>` -> `grades`; an unknown or non-source key -> `null`.
 *
 * Splitting on `:` is the right axis: every source name is colon-free, so the
 * snake_case names and the one camelCase outlier `schoolActivities` both
 * survive intact, and case is never normalised -- rows already carry that
 * spelling. It is also the rule `MorePageClient.tsx` already applies.
 *
 * Gating on `policyForSource` means a retired source cannot emit a key the
 * client has no mapping for.
 *
 * Read-path failure sentinels have the same `<source>:<connId>` shape
 * (`sync-on-read.service.ts`), but they close `'failed'` and the query below
 * is success-filtered, so they never reach here.
 */
export function baseSourceOf(runKey: string): string | null {
  // ADR-0025's backfill marker. Not a live source, and no page reads what it
  // wrote any differently from what the live source writes.
  if (runKey.startsWith('history:')) return null;
  const base = runKey.split(':')[0];
  return policyForSource(base) ? base : null;
}

/**
 * A short, order-independent digest of the whole map.
 *
 * Over epoch milliseconds rather than the ISO strings, so a formatting change
 * cannot move the version; sorted, so insertion order cannot; and prefixed
 * `v1-`, so a future format change forces a client-side mismatch rather than
 * a silent collision.
 */
export function digestOf(sources: DataVersionMap): string {
  const pairs = Object.keys(sources)
    .sort()
    .map((source) => `${source}=${new Date(sources[source]).getTime()}`)
    .join(';');
  return `v1-${createHash('sha256').update(pairs).digest('hex').slice(0, 16)}`;
}

@Injectable()
export class DataVersionService {
  private readonly logger = new Logger(DataVersionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly refreshProgress: RefreshProgressService,
  ) {}

  /**
   * Never throws.
   *
   * This is a background probe on every open tab. A 500 here would turn a
   * database blip into an error every parent's browser retries, and the client
   * has nothing useful to do with the failure anyway -- its per-query
   * `staleTime` is the backstop.
   */
  async forConnections(
    userId: string,
    connectionIds: readonly string[],
    scopeKey: string,
  ): Promise<DataVersionResult> {
    const cacheKey = `${DATA_VERSION_CACHE_PREFIX}${userId}:${scopeKey}`;

    const cached = await this.readCache(cacheKey);
    if (cached) return cached;

    const [sources, refreshing] = await Promise.all([
      this.readSourceMap(connectionIds),
      this.readRefreshing(connectionIds),
    ]);

    const result: DataVersionResult = {
      sources: sources ?? {},
      version: sources ? digestOf(sources) : UNAVAILABLE_VERSION,
      refreshing,
      connectionCount: connectionIds.length,
    };

    // An unavailable answer is not cached: that would hold the hiccup on
    // screen for the whole window after the database came back.
    if (sources) await this.writeCache(cacheKey, result);
    return result;
  }

  /** `null` when the read failed, which is distinct from "nothing synced". */
  private async readSourceMap(
    connectionIds: readonly string[],
  ): Promise<DataVersionMap | null> {
    try {
      // One query, covered by the existing
      // `@@index([householdConnectionId, status, endedAt])`. The rows returned
      // are the number of distinct source KEYS (sources x students, ~40), not
      // the size of the table.
      const rows = await this.prisma.syncRun.groupBy({
        by: ['source'],
        where: {
          status: 'success',
          OR: [
            { householdConnectionId: { in: [...connectionIds] } },
            // The branch-wide NULL rule: a cron-written run carries no
            // connection, and leaving it out would make every scheduled sync
            // invisible to the probe.
            { householdConnectionId: null },
          ],
        },
        _max: { endedAt: true },
      });

      const newest = new Map<string, Date>();
      for (const row of rows) {
        const base = baseSourceOf(row.source);
        const endedAt = row._max.endedAt;
        if (!base || !endedAt) continue;
        const existing = newest.get(base);
        if (!existing || endedAt > existing) newest.set(base, endedAt);
      }

      const sources: DataVersionMap = {};
      for (const [base, endedAt] of newest) {
        sources[base] = endedAt.toISOString();
      }
      return sources;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`data-version source read failed: ${message}`);
      return null;
    }
  }

  /**
   * Whether a refresh is in flight, as a KEEP POLLING hint.
   *
   * It closes a real hole in version-only polling: a tab that focuses
   * mid-refresh sees an unchanged map, concludes nothing changed and stops
   * looking, and the refresh then lands with nobody watching.
   *
   * It reuses `read()` + `isStale()` -- the same two calls `getStatus` makes,
   * one Redis GET per connection -- and deliberately does NOT reimplement
   * `PHASE_RANK`. Two tables that disagreed is the failure `source-policy.ts`
   * exists to prevent; this is a hint, and `/sync/status` stays the authority.
   */
  private async readRefreshing(connectionIds: readonly string[]): Promise<boolean> {
    try {
      const reads = await Promise.all(
        connectionIds.map((connectionId) => this.refreshProgress.read(connectionId)),
      );
      return reads.some(
        (read) =>
          read.ok &&
          read.envelope.phase === 'running' &&
          !this.refreshProgress.isStale(read.envelope),
      );
    } catch {
      // Redis unavailable degrades to a live read with no hint. The client's
      // scheduled poll still catches the refresh afterwards.
      return false;
    }
  }

  private async readCache(cacheKey: string): Promise<DataVersionResult | null> {
    try {
      const raw = await this.redis.get(cacheKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isDataVersionResult(parsed) ? parsed : null;
    } catch {
      // Redis must never fail this endpoint: fall through to a live compute.
      return null;
    }
  }

  private async writeCache(cacheKey: string, result: DataVersionResult): Promise<void> {
    try {
      await this.redis.set(cacheKey, JSON.stringify(result), DATA_VERSION_CACHE_SECONDS);
    } catch {
      // Same: a cache that cannot be written is a cache miss, not an error.
    }
  }
}

function isDataVersionResult(value: unknown): value is DataVersionResult {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.version === 'string' &&
    typeof candidate.refreshing === 'boolean' &&
    typeof candidate.connectionCount === 'number' &&
    typeof candidate.sources === 'object' &&
    candidate.sources !== null
  );
}

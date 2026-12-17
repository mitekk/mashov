import {
  Controller,
  Logger,
  Post,
  Get,
  Res,
  HttpCode,
  HttpStatus,
  Req,
  UnauthorizedException,
  NotFoundException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { SyncService } from './sync.service';
import type { ManualSyncRefreshResponse, ManualSyncStatus } from './sync.types';
import { PrismaService } from '../prisma/prisma.service';
import { RefreshProgressService } from './refresh-progress.service';
import type { RefreshEnvelope, RefreshTaskProgress } from './refresh-progress.service';
import { policyForTask } from './source-policy';
import { DataVersionService } from './data-version.service';

/**
 * One task's progress, plus the `sync_run.source` base name it writes.
 *
 * The envelope stores only the camelCase `task`, while `/more` keys its rows
 * on the snake_case `source`. `source-policy.ts` states the rule: a map keyed
 * on one and read by the other silently matches nothing. The translation
 * happens here, where `policyForTask` already lives, rather than in a second
 * copy of the table in the frontend.
 */
export interface SyncTaskStatus extends RefreshTaskProgress {
  source: string;
}

/**
 * What the client is told about the refresh it is waiting on.
 *
 * `idle` — nothing in flight. `stale` — a `running` envelope that stopped
 * being updated, so whoever owned it is gone. `unknown` — Redis could not be
 * read, which is explicitly not an error: the client keeps polling.
 */
export type SyncStatusPhase =
  | 'idle'
  | 'running'
  | 'stale'
  | 'success'
  | 'partial'
  | 'failed'
  | 'unknown';

/** One school's own progress, so the UI can say which is still syncing. */
export interface SyncStatusSchool {
  schoolId: string;
  semel: number;
  schoolName: string | null;
  phase: SyncStatusPhase;
  tasksTotal: number;
  tasksSettled: number;
  tasksFailed: number;
  currentTask: string | null;
}

export interface SyncStatusResponse {
  /** Legacy keys, same names and types as before, for old clients. */
  done: boolean;
  sourcesCompleted: number;
  sourcesTotal: number;
  phase: SyncStatusPhase;
  refreshId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  tasksTotal: number;
  tasksSettled: number;
  tasksFailed: number;
  currentTask: string | null;
  tasks: SyncTaskStatus[];
  /**
   * Per-school breakdown. One entry per active connection, so the first-login
   * screen can name the school it is waiting on rather than showing a bar that
   * stalls for no visible reason.
   */
  schools: SyncStatusSchool[];
}

/**
 * The answer to "has anything changed?", for the client's focus-time probe.
 *
 * `sources` is keyed on BASE source name and carries ISO-8601 UTC. A newer
 * backend may report a source this client has no mapping for, which is why
 * the frontend types it as an open record rather than a closed union.
 */
export interface DataVersionResponse {
  sources: Record<string, string>;
  version: string;
  /** A keep-polling hint. `GET /sync/status` is the authority on progress. */
  refreshing: boolean;
  /** 0 means no linked school, which is not an error. */
  connectionCount: number;
}

const IDLE_STATUS: Omit<SyncStatusResponse, 'phase'> = {
  done: false,
  sourcesCompleted: 0,
  sourcesTotal: 0,
  refreshId: null,
  startedAt: null,
  endedAt: null,
  tasksTotal: 0,
  tasksSettled: 0,
  tasksFailed: 0,
  currentTask: null,
  tasks: [],
  schools: [],
};

/** Worst-wins, so one school still running keeps the household running. */
const PHASE_RANK: Record<SyncStatusPhase, number> = {
  idle: 0,
  success: 1,
  unknown: 2,
  partial: 3,
  stale: 4,
  failed: 5,
  running: 6,
};

/** `running` beats a settled status, and a failure beats a success. */
const TASK_STATUS_RANK: Record<RefreshTaskProgress['status'], number> = {
  success: 0,
  failed: 1,
  running: 2,
};

/**
 * One entry per task across every school's envelope.
 *
 * With two connections the same task appears twice, and the two are rarely at
 * the same point: `running` has to win, or a `/more` row would stop spinning
 * the moment the FIRST school finished while the second was still fetching.
 */
function mergeTasks(tasks: RefreshTaskProgress[]): SyncTaskStatus[] {
  const byTask = new Map<string, SyncTaskStatus>();

  for (const task of tasks) {
    const existing = byTask.get(task.task);
    if (existing && TASK_STATUS_RANK[existing.status] >= TASK_STATUS_RANK[task.status]) {
      continue;
    }
    byTask.set(task.task, {
      ...task,
      // A task with no policy entry keys its row on its own name: wrong is
      // better than absent, and `source-policy.spec.ts` pins the table.
      source: policyForTask(task.task)?.source ?? task.task,
    });
  }

  return Array.from(byTask.values());
}

@Controller('sync')
export class SyncController {
  private readonly logger = new Logger(SyncController.name);

  constructor(
    private readonly syncService: SyncService,
    private readonly prisma: PrismaService,
    private readonly refreshProgress: RefreshProgressService,
    private readonly dataVersion: DataVersionService,
  ) {}

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async refresh(@Req() req: Request) {
    const userId = req.user?.userId;
    if (!userId) {
      throw new UnauthorizedException({
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated', details: [] },
      });
    }

    const connections = await this.resolveConnections(userId, req);

    // Sequential, concurrency 1. Two simultaneous Mashov logins from one
    // household is asking for a rate limit, and `refreshAll` already dedupes
    // per connection so there is nothing to gain from overlapping them.
    //
    // Caught per connection: one school's hard failure used to 500 the whole
    // endpoint and throw the other school's successful refresh away, which is
    // why the `?? 'failed'` below was unreachable.
    const results: Array<ManualSyncRefreshResponse | null> = [];
    let firstError: unknown;
    for (const connection of connections) {
      try {
        results.push(
          await this.syncService.refreshAll({
            connectionId: connection.id,
            // Every FAST-MOVING page-visible source: the ones a page reads
            // from our own tables whose TTL is under a day. `timetable`,
            // `bells`, `groups`, `lessons_count` and `user_details` are page
            // reads too, but all five carry a 7-day TTL and are left to
            // `SyncOnReadService`, which fetches them on first view. Putting a
            // weekly-cadence fetch behind a button a parent can press five
            // times a minute buys nothing.
            taskSet: 'login',
            // A person asked for this. A TTL-respecting refresh would do
            // nothing when the data is already fresh, and they would watch a
            // spinner and see no change. `@Throttle` bounds the cost.
            respectTtl: false,
          }),
        );
      } catch (error) {
        firstError ??= error;
        results.push(null);
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Refresh of connection ${connection.id} threw: ${message}`);
      }
    }

    const settled = results.filter((result): result is ManualSyncRefreshResponse => !!result);
    // A refresh that achieved nothing stays a 500, or `SyncingPageClient`'s
    // `default:` branch stops reporting a failed trigger.
    //
    // `firstError` is always set here today, because `resolveConnections`
    // throws 404 on an empty list, so `settled.length === 0` implies at least
    // one iteration that threw. That invariant lives one function away: if the
    // 404 ever moves, a bare `throw undefined` becomes a 500 with nothing in
    // the log to say why.
    if (settled.length === 0) {
      throw firstError ?? new Error('no connection produced a refresh result');
    }

    const schools = connections.map((connection, index) => ({
      schoolId: connection.id,
      semel: connection.schoolCode,
      schoolName: connection.schoolName,
      status: (results[index]?.status ?? 'failed') as ManualSyncStatus,
    }));

    // Every legacy field described the FIRST connection only: `status`,
    // `tasks`, the per-task counts. A household where A succeeded and B came
    // back `partial` was told `success`.
    //
    // Worst-wins over the per-school statuses, reduced with the same
    // `PHASE_RANK` `getStatus` uses rather than a second ranking table. The
    // span is earliest start to latest end -- the refresh as the parent
    // experienced it, matching `getStatus`'s choice over its envelopes. With
    // one school all of this is byte-identical to before, so existing clients
    // and the six e2e MOCK constants keep working; `schools` is additive.
    const startedAt = settled
      .map((result) => result.startedAt)
      .reduce((earliest, value) => (value < earliest ? value : earliest));
    const endedAt = settled
      .map((result) => result.endedAt)
      .reduce((latest, value) => (value > latest ? value : latest));

    return {
      status: schools
        .map((school) => school.status)
        .reduce((worst, status) => (PHASE_RANK[status] > PHASE_RANK[worst] ? status : worst)),
      startedAt,
      endedAt,
      durationMs: new Date(endedAt).getTime() - new Date(startedAt).getTime(),
      tasks: settled.flatMap((result) => result.tasks),
      schools,
    };
  }

  /**
   * The connections a request is about: one when `schoolId` names it, else all
   * of the user's active ones.
   *
   * A `schoolId` belonging to another household is a 404, not a 403 -- a 403
   * would confirm the id exists.
   */
  private async resolveConnections(userId: string, req: Request) {
    const connections = await this.resolveConnectionsForRead(userId, req);

    // The strict half, and the only difference from the read resolver: there
    // is nothing to refresh for a household with no school, and `refresh`
    // relies on this throwing -- see the `firstError` note above.
    if (connections.length === 0) {
      throw new NotFoundException({
        error: {
          code: 'NOT_FOUND',
          message: 'No active connection found for this user',
          details: [],
        },
      });
    }

    return connections;
  }

  /**
   * The same lookup, for the READ endpoints that must tolerate a household
   * with no school yet.
   *
   * `resolveConnections` above 404s on an empty list, which is right for a
   * refresh -- there is nothing to refresh -- and wrong for `/sync/status` and
   * `/sync/data-version`, which the first-login screen and the version probe
   * both poll before any connection exists. A named `schoolId` that resolves
   * to nothing is still the one 404, and still a 404 rather than a 403: a 403
   * would confirm the id exists.
   */
  private async resolveConnectionsForRead(userId: string, req: Request) {
    const schoolId = typeof req.query?.schoolId === 'string' ? req.query.schoolId : undefined;

    const connections = await this.prisma.householdConnection.findMany({
      where: { userId, active: true, ...(schoolId ? { id: schoolId } : {}) },
      orderBy: { lastLoginAt: 'desc' },
      select: { id: true, schoolCode: true, schoolName: true },
    });

    if (connections.length === 0 && schoolId) {
      throw new NotFoundException({
        error: {
          code: 'NOT_FOUND',
          message: 'No such school is connected to this account',
          details: [],
        },
      });
    }

    return connections;
  }

  /**
   * Completion as the refresh itself reports it, never as a count of rows.
   *
   * This used to group `sync_run` by `source`, keep the successes from the
   * last 30 minutes, and call it done at 16. Source keys are per-student and
   * per-connection, so 16 was only ever right for one child with every source
   * succeeding: a single failed source parked the first-login screen one short
   * of a target it could never reach, and two children tripped `done` while a
   * third of the refresh was still running. It no longer reads `sync_run` at
   * all — which retires the `history:` exclusion and the 30-minute window with
   * it.
   */
  @Get('status')
  async getStatus(@Req() req: Request): Promise<SyncStatusResponse> {
    const userId = req.user?.userId;
    if (!userId) {
      throw new UnauthorizedException({
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated', details: [] },
      });
    }

    const connections = await this.resolveConnectionsForRead(userId, req);

    if (connections.length === 0) {
      // `idle`, not 404: this is what the first-login screen polls before a
      // connection exists. A named schoolId that resolves to nothing has
      // already 404'd inside the resolver.
      return { ...IDLE_STATUS, phase: 'idle' };
    }

    const reads = await Promise.all(
      connections.map(async (connection) => ({
        connection,
        read: await this.refreshProgress.read(connection.id),
      })),
    );

    const schools: SyncStatusSchool[] = reads.map(({ connection, read }) => {
      if (!read.ok) {
        return {
          schoolId: connection.id,
          semel: connection.schoolCode,
          schoolName: connection.schoolName,
          phase: read.reason === 'missing' ? ('idle' as const) : ('unknown' as const),
          tasksTotal: 0,
          tasksSettled: 0,
          tasksFailed: 0,
          currentTask: null,
        };
      }
      return {
        schoolId: connection.id,
        semel: connection.schoolCode,
        schoolName: connection.schoolName,
        phase: this.resolvePhase(read.envelope),
        tasksTotal: read.envelope.tasksTotal,
        tasksSettled: read.envelope.tasksSettled,
        tasksFailed: read.envelope.tasksFailed,
        currentTask: read.envelope.currentTask,
      };
    });

    const envelopes = reads
      .map(({ read }) => (read.ok ? read.envelope : null))
      .filter((envelope): envelope is RefreshEnvelope => envelope !== null);

    if (envelopes.length === 0) {
      // Every read failed. `unavailable` keeps the client polling rather than
      // returning a 500: Redis being down is not the user's problem, and the
      // frontend's other two exits (the trigger resolving, the hard cap) still
      // work.
      const anyUnavailable = reads.some(
        ({ read }) => !read.ok && read.reason !== 'missing',
      );
      return {
        ...IDLE_STATUS,
        phase: anyUnavailable ? 'unknown' : 'idle',
        schools,
      };
    }

    // Worst-wins: `done` only once EVERY school has stopped running. One
    // school finishing first must not release the first-login screen while the
    // other is still fetching, which is what a per-connection read did.
    const phase = schools
      .map((school) => school.phase)
      .reduce((a, b) => (PHASE_RANK[b] > PHASE_RANK[a] ? b : a));

    const sum = (pick: (envelope: RefreshEnvelope) => number) =>
      envelopes.reduce((total, envelope) => total + pick(envelope), 0);

    // The newest start and the latest end across the household: the refresh as
    // the user experiences it, not as one connection saw it.
    const startedAt = envelopes.map((envelope) => envelope.startedAt).sort()[0] ?? null;
    const endedAts = envelopes.map((envelope) => envelope.endedAt);
    const endedAt = endedAts.includes(null)
      ? null
      : (endedAts.filter((value): value is string => value !== null).sort().reverse()[0] ?? null);

    const tasksTotal = sum((envelope) => envelope.tasksTotal);
    const tasksSettled = sum((envelope) => envelope.tasksSettled);

    return {
      done: phase !== 'running',
      sourcesCompleted: tasksSettled,
      sourcesTotal: tasksTotal,
      phase,
      // One id is all a client can use; the per-school breakdown carries the
      // rest.
      refreshId: envelopes[0].refreshId,
      startedAt,
      endedAt,
      tasksTotal,
      tasksSettled,
      tasksFailed: sum((envelope) => envelope.tasksFailed),
      currentTask:
        schools.find((school) => school.phase === 'running')?.currentTask ??
        envelopes[0].currentTask,
      tasks: mergeTasks(envelopes.flatMap((envelope) => envelope.tasks)),
      schools,
    };
  }

  /**
   * One short digest of the newest successful sync per base source.
   *
   * The client holds this against its last answer and invalidates only the
   * query families whose source actually moved; nothing changed means zero
   * content refetches. See ADR-0048 for why a version compare rather than
   * shorter cache lifetimes, and `data-version.service.ts` for why the
   * granularity is base source and not per student.
   *
   * `Cache-Control: no-store` is load-bearing. Without it the proxy can serve
   * a stale version indefinitely, and the probe then reports "no change"
   * forever -- a staleness bug inside the fix for staleness.
   *
   * It is now also REDUNDANT: `noStore` in main.ts sets the same value on every
   * response. Kept rather than deleted, because this call was added for a
   * measured reason and the blanket default is a posture that a future ADR
   * could reverse; this route would then silently lose a guarantee it depends
   * on. Redundant, not wrong.
   *
   * Reaches `sync_run` ONLY through the injected service, never through
   * `this.prisma`: see the note at this endpoint's `describe` block.
   *
   * The `@Throttle` below is per IP, not per user -- Nest's default tracker,
   * as on every other route here (`feedback.controller.ts` says the same of
   * its own) -- so a whole school's parents behind one NAT share one budget.
   * `ThrottlerGuard` also runs BEFORE the handler, so the service's 5-second
   * Redis cache does not reduce what a request costs against it: the cache
   * bounds database reads (~12 a minute per caller, however many tabs they
   * refocus), and nothing bounds throttle consumption but the limit itself.
   *
   * The arithmetic that sets the limit is the client's two cadences: a tab
   * polls every 300s normally (0.2 a minute) and every 5s while that parent's
   * own household is refreshing (12 a minute, `DATA_VERSION_REFRESHING_POLL_MS`).
   * 120 a minute therefore covers ten concurrently refreshing tabs behind one
   * address, or several hundred idle ones. Being throttled is survivable
   * rather than free: `retry: false` swallows the 429, the next focus or
   * interval re-asks, and the refreshing parent's OWN content is invalidated
   * directly by `useSyncRefresh` -- the hint exists for their other tabs. A
   * per-user tracker would need a custom guard for one read-only route, and
   * would have to leave the auth routes per IP.
   */
  @Get('data-version')
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  async getDataVersion(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DataVersionResponse> {
    const userId = req.user?.userId;
    if (!userId) {
      throw new UnauthorizedException({
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated', details: [] },
      });
    }

    res.setHeader('Cache-Control', 'no-store');

    const schoolId = typeof req.query?.schoolId === 'string' ? req.query.schoolId : undefined;
    // Every active connection, not the `findFirst` that `source-health` uses:
    // the version has to move when ANY of a household's schools syncs.
    const connections = await this.resolveConnectionsForRead(userId, req);

    return this.dataVersion.forConnections(
      userId,
      connections.map((connection) => connection.id),
      schoolId ?? 'all',
    );
  }

  private resolvePhase(envelope: RefreshEnvelope): SyncStatusPhase {
    if (envelope.phase !== 'running') return envelope.phase;
    // A backend that died mid-refresh never writes a terminal phase. The
    // staleness clock releases every waiting client at once.
    return this.refreshProgress.isStale(envelope) ? 'stale' : 'running';
  }
}

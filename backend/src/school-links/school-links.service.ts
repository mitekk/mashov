import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { EncryptionService } from '../session/encryption.service';
import { SchoolYearService } from '../common/school-year/school-year.service';
import { SyncService } from '../sync/sync.service';
import { ConnectionService } from '../connection/connection.service';
import { MashovCredentialValidatorService } from '../common/mashov-login/mashov-credential-validator.service';
import { AppSessionService } from '../app-session/app-session.service';
import { householdAdoptionEnabled } from '../common/adoption-flag';
import { resolveSchoolLabels } from '../common/school-label';
import {
  connectionStudentWhere,
  linkStudentsToConnection,
} from '../common/student-links';

/**
 * How many schools one household may connect.
 *
 * Every per-student sync task fans out across active connections, so this
 * bounds the upstream call volume against an API that rate-limits. Four is
 * well past any real family and still a bound.
 */
export const MAX_ACTIVE_LINKS = 4;

const LINK_RATE_LIMIT_MAX = 5;
const LINK_RATE_LIMIT_WINDOW_SECONDS = 900; // 15 minutes

/**
 * One connected Mashov account, as the management screen needs it.
 *
 * Never carries the password, in any form. `username` is shown because a
 * parent with two accounts needs to tell them apart; the encrypted password
 * exists only in `household_connection`.
 */
export interface SchoolLink {
  id: string;
  semel: number;
  schoolName: string;
  shortLabel: string;
  schoolYear: number;
  username: string;
  childrenCount: number;
  isPrimary: boolean;
  lastLoginAt: string | null;
  /** `null` means the first sync has not finished -- the UI says so. */
  lastSyncAt: string | null;
  active: boolean;
  /**
   * The stored Mashov password no longer works -- today, because a password
   * reset driven through our own recovery flow succeeded.
   *
   * Load-bearing for a multi-school household: reset school B, sign in with
   * school A's password, and the app has a perfectly valid session while B's
   * background sync is dead. Only a per-school flag can say which one needs
   * attention. Cleared by any sign-in for that school, which rewrites the
   * credential anyway.
   */
  credentialStale: boolean;
}

/** The slice of a link `GET /auth/me` carries, for every page's badges. */
export interface MeSchool {
  id: string;
  semel: number;
  schoolName: string;
  shortLabel: string;
  schoolYear: number;
  /**
   * The stored Mashov password no longer works -- today, because a password
   * reset driven through our own recovery flow succeeded.
   *
   * Load-bearing for a multi-school household: reset school B, sign in with
   * school A's password, and the app has a perfectly valid session while B's
   * background sync is dead. Only a per-school flag can say which one needs
   * attention. Cleared by any sign-in for that school, which rewrites the
   * credential anyway.
   */
  credentialStale: boolean;
}

@Injectable()
export class SchoolLinksService {
  private readonly logger = new Logger(SchoolLinksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly encryption: EncryptionService,
    private readonly schoolYearService: SchoolYearService,
    private readonly validator: MashovCredentialValidatorService,
    private readonly syncService: SyncService,
    private readonly connectionService: ConnectionService,
    private readonly appSession: AppSessionService,
  ) {}

  /**
   * Link another Mashov account to this household.
   *
   * Does NOT wait for a sync. The roster arrives in the login response, so the
   * children are persisted here and the connection is immediately usable; the
   * rest of the data takes minutes, and holding an HTTP request open for it
   * would time out at the proxy and tell the parent it failed.
   */
  async createLink(
    userId: string,
    input: {
      semel: number;
      username: string;
      password: string;
      /**
       * The parent's explicit "yes, move that household's school here".
       *
       * Two calls rather than one: a merge revokes another household's
       * sessions and moves its state, so it must not happen as a side effect
       * of submitting the add-school form. The confirm re-sends the
       * credentials the form still holds -- one extra upstream login, which
       * the rate limit already bounds -- rather than parking a decrypted
       * password or a merge ticket in Redis.
       */
      confirmMerge?: boolean;
    },
  ): Promise<SchoolLink> {
    const semel = Number(input.semel);

    // Checked before reaching upstream: no point spending a Mashov login, or
    // a rate-limit slot, on a school that cannot be added. Split in two
    // because only the first half is free: it reads this household's own rows
    // and so costs nothing to refuse, while the foreign-owner check queries
    // across every household and must stay behind the limit.
    await this.assertLinkableFromOwnLinks(userId, semel, input.username);

    await this.checkRateLimit(userId);

    // Looked up here, decided much later. R17 put this query behind the rate
    // limit because it is an existence oracle on (schoolCode, username)
    // across every household on the deployment; the *verdict* waits until the
    // caller has proved they hold this school's password, because that proof
    // is the whole authorisation for a merge -- the same one adoption relies
    // on (ADR-0029). Moving the decision later strictly reduces what an
    // unauthorised caller learns: today's refusal arrives with no password
    // proven at all.
    const foreignOwner = await this.findForeignOwner(userId, semel, input.username);

    // This school's year is resolved independently. It can legitimately differ
    // from the household's other school -- that is the whole reason the year
    // is per connection.
    const candidate = (await this.schoolYearService.resolveForSchool(semel)).year;

    let year = candidate;
    let login = await this.validator.validate({
      semel,
      year,
      username: input.username,
      password: input.password,
    });

    // Mashov is the authority on which year is active, and its cookies are
    // year-scoped, so a corrected year needs a fresh login. Capped at one
    // retry, exactly as sign-in does it.
    const reconciled = this.schoolYearService.reconcileFromLogin(year, login.data);
    if (reconciled.changed) {
      this.logger.warn(
        `Mashov reports active year=${reconciled.year} for semel=${semel} (sent ${year}); re-logging in`,
      );
      this.schoolYearService.invalidate(semel);
      try {
        login = await this.validator.validate({
          semel,
          year: reconciled.year,
          username: input.username,
          password: input.password,
        });
        year = reconciled.year;
      } catch (retryErr) {
        // The first login already succeeded, so the credentials are good.
        // Reporting this as INVALID_CREDENTIALS would send the parent off to
        // retype a password that was correct.
        this.logger.error(
          `Re-login at year=${reconciled.year} failed for semel=${semel}; keeping year ${year}: ${
            retryErr instanceof Error ? retryErr.message : 'unknown error'
          }`,
        );
      }
    }

    const children = login.data.accessToken?.children ?? [];

    // Refused BEFORE anything is persisted. A childless connection shows up as
    // a school with no children and a filter chip that matches nothing, which
    // a parent cannot diagnose and cannot act on.
    if (children.length === 0) {
      const inactiveCount = Array.isArray(login.data.accessToken?.inactiveChildren)
        ? login.data.accessToken.inactiveChildren.length
        : 0;
      if (inactiveCount > 0) {
        throw new UnprocessableEntityException({
          error: {
            code: 'NO_ACTIVE_CHILDREN',
            message: 'Every child in this account is inactive at the school',
            details: [],
          },
        });
      }
      throw new UnprocessableEntityException({
        error: {
          code: 'NO_CHILDREN_FOUND',
          message: 'No children found in this account',
          details: [],
        },
      });
    }

    // After the credentials and the roster are both proven, and before
    // anything is persisted.
    if (foreignOwner) {
      const schoolName =
        login.data.accessToken?.schoolSettings?.schoolName ??
        (await this.schoolYearService.schoolNameFor(semel)) ??
        String(semel);

      if (!foreignOwner.mergeable) {
        // A household actively using other schools is not an orphan:
        // `AppUser.mergedIntoUserId` is documented as "this AppUser's ONLY
        // connection was absorbed", and pulling one school out of a live
        // two-school household would leave that pointer naming a household
        // that still exists. That state keeps the old refusal; the parent can
        // unlink from the other household's side. The same refusal covers
        // `MASHOV_ENABLE_SCHOOL_LINK_ADOPTION=false`, which turns the whole
        // trust model off.
        throw this.alreadyLinked();
      }

      if (!input.confirmMerge) {
        throw new ConflictException({
          error: {
            code: 'MERGE_AVAILABLE',
            message:
              'This Mashov account is connected to a separate household in this app',
            details: [],
            // Only what a parent needs to recognise what they are about to
            // move -- and both values come from the login THEY just
            // authenticated, not from the other household's rows. No email,
            // no phone, no other parent's name.
            merge: { schoolName, childrenCount: children.length },
          },
        });
      }

      await this.performMerge({
        userId,
        orphanUserId: foreignOwner.ownerUserId,
        connectionId: foreignOwner.connectionId,
      });
    }

    const connectionId = await this.persistLink({
      userId,
      semel,
      year,
      username: input.username,
      password: input.password,
      login,
    });

    // Fired, not awaited. The response returns as soon as the children exist;
    // the frontend then watches /sync/status for this school.
    void this.syncService
      // The `login` set -- the same one `POST /sync/refresh` runs, and the
      // second of its two producers. It covers every fast-moving source a page
      // reads from our own tables, grades and notices included, so those tabs
      // have content before the parent opens them. The near-static half
      // (timetable, bells, groups, lessons_count, user_details) is left to
      // `SyncOnReadService` on first view.
      .refreshAll({ connectionId, taskSet: 'login', respectTtl: false })
      .catch((error: unknown) =>
        this.logger.error(
          `Background refresh for new connection ${connectionId} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );

    const links = await this.listLinks(userId);
    const created = links.find((link) => link.id === connectionId);
    if (!created) {
      throw new Error(`Link ${connectionId} vanished immediately after being created`);
    }
    return created;
  }

  /**
   * Re-validate and store new credentials for one school.
   *
   * Delegates to ConnectionService, which already owned this logic and its
   * UPSTREAM_ERROR / INVALID_CREDENTIALS split.
   */
  async updateLink(
    userId: string,
    connectionId: string,
    body: { username?: string; password?: string },
  ): Promise<SchoolLink> {
    await this.assertOwned(userId, connectionId);
    await this.connectionService.updateConnection(
      userId,
      body.username,
      body.password,
      connectionId,
    );

    const links = await this.listLinks(userId);
    const updated = links.find((link) => link.id === connectionId);
    if (!updated) {
      throw new NotFoundException({
        error: {
          code: 'NOT_FOUND',
          message: 'No such school is connected to this account',
          details: [],
        },
      });
    }
    return updated;
  }

  /** Unlink one school, or every school. */
  async deleteLink(userId: string, connectionId?: string): Promise<void> {
    if (connectionId) await this.assertOwned(userId, connectionId);
    await this.connectionService.deleteConnection(userId, connectionId);
  }

  /**
   * 404 for a school this household does not have.
   *
   * 404 rather than 403: a 403 would confirm the id names a real connection,
   * which is exactly what a stranger holding an id must not learn.
   */
  private async assertOwned(userId: string, connectionId: string): Promise<void> {
    const owned = await this.prisma.householdConnection.findFirst({
      where: { id: connectionId, userId },
      select: { id: true },
    });
    if (!owned) {
      throw new NotFoundException({
        error: {
          code: 'NOT_FOUND',
          message: 'No such school is connected to this account',
          details: [],
        },
      });
    }
  }

  /**
   * Why a school might not be addable, judged from the caller's OWN links.
   *
   * CONNECTION_ALREADY_LINKED is the same account twice. SCHOOL_ALREADY_LINKED
   * is a second account at a school the household already has -- the schema
   * permits it, but it would duplicate every child and break the
   * one-chip-per-school model, so it is refused rather than half-supported.
   *
   * Separate from `assertNoForeignOwner` so the call site can run this one
   * before the rate limit: every refusal here is decided from rows the caller
   * already owns, which tells them nothing they did not know and costs no
   * upstream call.
   */
  private async assertLinkableFromOwnLinks(
    userId: string,
    semel: number,
    username: string,
  ): Promise<void> {
    const existing = await this.prisma.householdConnection.findMany({
      where: { userId, active: true },
      select: { id: true, schoolCode: true, username: true },
    });

    if (existing.some((row) => row.schoolCode === semel && row.username === username)) {
      throw new ConflictException({
        error: {
          code: 'CONNECTION_ALREADY_LINKED',
          message: 'This account is already linked',
          details: [],
        },
      });
    }

    if (existing.some((row) => row.schoolCode === semel)) {
      throw new ConflictException({
        error: {
          code: 'SCHOOL_ALREADY_LINKED',
          message: 'This school is already linked to the account',
          details: [],
        },
      });
    }

    if (existing.length >= MAX_ACTIVE_LINKS) {
      throw new ConflictException({
        error: {
          code: 'LIMIT_REACHED',
          message: `At most ${MAX_ACTIVE_LINKS} schools can be linked`,
          details: [],
        },
      });
    }
  }

  /**
   * Who else owns this Mashov account, if anyone -- a verdict, not a throw.
   *
   * Behind the rate limit on purpose, unlike the checks above: this lookup is
   * an existence oracle on `(schoolCode, username)` across every household on
   * the deployment, so an authenticated caller who could probe it without
   * bound could enumerate parent usernames school by school. It returns rather
   * than throwing so the caller can decide between a merge and a refusal only
   * after `validator.validate` has succeeded.
   */
  private async findForeignOwner(
    userId: string,
    semel: number,
    username: string,
  ): Promise<{
    ownerUserId: string;
    connectionId: string;
    /**
     * True when this is the owner's only active connection -- the state
     * `AppUser.mergedIntoUserId` is defined for.
     */
    mergeable: boolean;
  } | null> {
    // A connection that exists but belongs to nobody -- unlinked earlier, or
    // created by a first sign-in that was never adopted -- is re-parented
    // rather than refused, which is what makes unlink-then-relink work.
    const existing = await this.prisma.householdConnection.findUnique({
      where: { schoolCode_username: { schoolCode: semel, username } },
      select: { id: true, userId: true },
    });
    if (!existing?.userId || existing.userId === userId) return null;

    // The same switch that turns sign-in adoption off turns the merge off. A
    // merge is a strictly more invasive form of the same trust model, and a
    // switch covering only sign-in would go inert for the households that had
    // already merged -- `mergedIntoUserId` routes their next sign-in anyway.
    if (!householdAdoptionEnabled()) {
      return { ownerUserId: existing.userId, connectionId: existing.id, mergeable: false };
    }

    const otherActive = await this.countOtherActiveConnections(existing.userId, existing.id);

    return {
      ownerUserId: existing.userId,
      connectionId: existing.id,
      mergeable: otherActive === 0,
    };
  }

  /** Active connections one household holds besides the named one. */
  private async countOtherActiveConnections(
    userId: string,
    exceptConnectionId: string,
  ): Promise<number> {
    return this.prisma.householdConnection.count({
      where: { userId, active: true, id: { not: exceptConnectionId } },
    });
  }

  /** The refusal a non-mergeable foreign owner gets, in one place. */
  private alreadyLinked(): ConflictException {
    return new ConflictException({
      error: {
        code: 'CONNECTION_ALREADY_LINKED',
        message: 'This account is already linked',
        details: [],
      },
    });
  }

  /**
   * Absorb an orphan household into the caller's.
   *
   * The transaction ADR-0029's reversibility story implied and nothing
   * implemented: re-parent the connection, point the orphan `AppUser` at the
   * surviving household, revoke the orphan's sessions, and move the rows that
   * are keyed on `userId` rather than on the connection. Everything keyed on
   * `householdConnectionId` or `studentGuid` -- mail, notifications, students,
   * releases, homework, behaviour, sync runs -- travels with the re-parented
   * connection and is not touched here.
   *
   * The orphan `AppUser` row survives: `AppSession.userId` is a required
   * relation with no `onDelete`, so it cannot be deleted, and keeping it is
   * what makes `mergedIntoUserId` an audit trail rather than a hole.
   *
   * The Redis session mirror is the load-bearing part, and the order is the
   * interesting bit. `AppSessionService.validateSession` answers from
   * `session:<token>` **without consulting the database** and rolls its own
   * TTL, so a session revoked in Postgres stays live until the key is gone.
   * The keys are therefore deleted BOTH before and after the transaction:
   * the pre-commit delete is self-healing if the transaction rolls back (the
   * next request re-validates against a still-live row and repopulates), and
   * the post-commit pass closes the race where a request repopulated the
   * cache from the not-yet-revoked row. Neither alone is airtight.
   * `revokeAllSessionsForUser` issues its own prisma calls, so it is not
   * enlistable in the transaction -- the DB revoke happens inside it and that
   * method runs after the commit, where it also catches a session minted
   * mid-merge.
   */
  private async performMerge(args: {
    userId: string;
    orphanUserId: string;
    connectionId: string;
  }): Promise<void> {
    const { userId, orphanUserId, connectionId } = args;

    const before = await this.prisma.appSession.findMany({
      where: { userId: orphanUserId, revokedAt: null },
      select: { sessionToken: true },
    });
    for (const session of before) {
      await this.redis.del(`session:${session.sessionToken}`);
    }

    await this.prisma.$transaction(async (tx) => {
      // Re-asserted inside the transaction, because the verdict was reached
      // before an upstream login that takes seconds. Keyed on the owner it
      // was reached against: a connection that changed hands in the meantime
      // matches nothing, and 0 rows aborts rather than silently stealing it.
      const repointed = await tx.householdConnection.updateMany({
        where: { id: connectionId, userId: orphanUserId },
        data: { userId, linkedByUserId: userId, linkedAt: new Date() },
      });
      if (repointed.count === 0) throw this.alreadyLinked();

      // And the orphan must still be an orphan. Without this, a household
      // that added a second school inside that window gets split anyway --
      // exactly what the `mergeable` verdict exists to prevent -- leaving
      // `mergedIntoUserId` naming a household that still exists.
      const stillOther = await tx.householdConnection.count({
        where: { userId: orphanUserId, active: true, id: { not: connectionId } },
      });
      if (stillOther > 0) throw this.alreadyLinked();

      await tx.appUser.update({
        where: { id: orphanUserId },
        data: { mergedIntoUserId: userId },
      });

      await tx.appSession.updateMany({
        where: { userId: orphanUserId, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      // The unique key is `[userId, studentGuid, channel, address]`, so the
      // same (child, chat) tuple CAN exist under both households -- and for
      // the household this merge exists for it usually does: both parents
      // linked the family group chat for the same child. Re-pointing the
      // orphan's row onto a tuple the survivor already holds is a P2002
      // inside this transaction, which fails the whole merge, identically on
      // every retry.
      //
      // The survivor's own row wins and the orphan's duplicate is dropped,
      // rather than the reverse: the surviving row is the one whose
      // `activeFrom` and `enabled` the parent has been living with, and a
      // subscription dropped here is one the parent can re-create from the
      // wizard in a few taps.
      const ours = await tx.digestRecipient.findMany({
        where: { userId },
        select: { studentGuid: true, channel: true, address: true },
      });
      if (ours.length > 0) {
        await tx.digestRecipient.deleteMany({
          where: {
            userId: orphanUserId,
            OR: ours.map((row) => ({
              studentGuid: row.studentGuid,
              channel: row.channel,
              address: row.address,
            })),
          },
        });
      }

      await tx.digestRecipient.updateMany({
        where: { userId: orphanUserId },
        data: { userId },
      });

      // The dedup ledger and the delivery log travel with the subscription.
      // Both gained a `userId` with the per-user digest (ADR-0035), and
      // leaving them behind is not a tidiness problem: the repointed recipient
      // row keeps its `activeFrom`, which can be months old, so the merged
      // household's next run would arrive at an empty ledger and re-report the
      // entire active window -- today's behaviour, three days of newly
      // assigned homework, fourteen days of hint-matched due homework, seven
      // days of consent forms. That is the backlog the migration's ledger copy
      // exists to prevent, arriving through the other door.
      //
      // Colliding rows first, as with the recipients above, because the dedup
      // unique now carries `userId` and a shared child can legitimately have
      // a row under both households.
      //
      // By correlated subquery rather than reading the survivor's keys and
      // passing them back as an OR list: the recipient table holds a handful
      // of rows per household, but the ledger holds one per reported item for
      // ninety days, and a key list that long would exceed Postgres's 16-bit
      // bind-parameter limit -- the same failure class connection.service.ts
      // documents, where it breaks an unlink permanently.
      await tx.$executeRaw`
        DELETE FROM "digest_reported_item" o
        WHERE o."userId" = ${orphanUserId}
          AND EXISTS (
            SELECT 1
            FROM "digest_reported_item" t
            WHERE t."userId" = ${userId}
              AND t."studentGuid" = o."studentGuid"
              AND t."itemType" = o."itemType"
              AND t."itemId" = o."itemId"
              AND t."contentHash" = o."contentHash"
          )
      `;

      await tx.digestReportedItem.updateMany({
        where: { userId: orphanUserId },
        data: { userId },
      });

      // No unique key here, so nothing to collide: the history of both
      // households simply becomes the history of the one that survives.
      await tx.digestDelivery.updateMany({
        where: { userId: orphanUserId },
        data: { userId },
      });

      // Not named in B2, found while reading: `SchoolActivity.userId` is
      // required with no AppUser relation, so the orphan's consent rows would
      // otherwise strand on an AppUser nobody signs into. Scoped to the
      // connection that is travelling, which makes it collision-free against
      // `[userId, householdConnectionId, schoolYear, activityId]` -- A cannot
      // hold a row stamped to a connection it never owned.
      //
      // A row stamped to NO connection is deliberately left behind, and not
      // because it would collide: `householdConnectionId` is nullable and
      // Postgres treats NULLs as distinct in a unique index, so two
      // `(A, NULL, year, activityId)` rows coexist fine. The reason is that
      // `activityId` is a per-school counter -- literally `1` in the captured
      // payload -- so an unstamped row names no school and no particular
      // activity. Re-pointing it would put an unattributable consent request
      // in the merged household's list, next to A's own unstamped row for
      // "activity 1". It stays with the retired AppUser, which
      // `mergedIntoUserId` keeps interpretable.
      await tx.schoolActivity.updateMany({
        where: { userId: orphanUserId, householdConnectionId: connectionId },
        data: { userId },
      });

      // Copied rather than moved, conflicts skipped: the surviving
      // household's own read/unread and archive value wins for an item it
      // already holds. A merge that 500s halfway on a unique violation is
      // worse than one that keeps A's preference.
      const states = await tx.userItemState.findMany({
        where: { userId: orphanUserId },
      });
      if (states.length > 0) {
        await tx.userItemState.createMany({
          data: states.map((state) => ({
            userId,
            itemType: state.itemType,
            itemId: state.itemId,
            isNew: state.isNew,
            isArchived: state.isArchived,
          })),
          skipDuplicates: true,
        });
      }
    });

    // Both halves are load-bearing, and neither replaces the other.
    //
    // `revokeAllSessionsForUser` catches a session minted *during* the merge,
    // which the pre-read list above cannot know about. It cannot catch the
    // sessions this merge just revoked: it deletes keys only for what its own
    // `revokedAt: null` query returns, and the transaction has already set
    // `revokedAt` on all of them -- so for those it finds nothing and clears
    // nothing.
    //
    // Re-deleting the pre-read tokens is what closes the repopulation race: a
    // request that re-validated while the transaction was open saw a row
    // whose uncommitted `revokedAt` was invisible to it, repopulated
    // `session:<token>` with a rolling 300s TTL, and -- because
    // `validateSession` answers from the cache without a DB read -- would
    // otherwise keep that session alive indefinitely, authenticated as a
    // household that now owns nothing.
    await this.appSession.revokeAllSessionsForUser(orphanUserId);
    for (const session of before) {
      await this.redis.del(`session:${session.sessionToken}`);
    }

    this.logger.warn(
      `Merged household ${orphanUserId} into ${userId} via connection ${connectionId}; ` +
        `${before.length} session(s) revoked`,
    );
  }

  /**
   * The connection row and its children, in the same shape sign-in writes.
   *
   * One upsert on (schoolCode, username) -- the identity key -- so an orphaned
   * row from an earlier unlink is adopted rather than duplicated.
   */
  private async persistLink(args: {
    userId: string;
    semel: number;
    year: number;
    username: string;
    password: string;
    login: { data: MashovLoginPayloadLike; newUniqueId: string | undefined };
  }): Promise<string> {
    const { userId, semel, year, username, password, login } = args;
    const schoolSettings = login.data.accessToken?.schoolSettings;
    const enrolledYears = login.data.accessToken?.userSchoolYears;

    // T13 finding 1: some schools' login omits `schoolSettings.schoolName`
    // entirely, and passing that through stored NULL — which the
    // `?? String(schoolCode)` fallbacks downstream then turned into a bare
    // semel on the chip and the contact card. The public `/api/schools` list
    // has the name, and `SchoolYearService` already fetched that list to
    // resolve the year above, so this is a cache hit rather than a new call.
    //
    // `undefined` rather than null when neither source has one: Prisma leaves
    // an existing field alone on `undefined`, so the fallback can never
    // downgrade a good name already stored.
    const resolvedSchoolName =
      schoolSettings?.schoolName ?? (await this.schoolYearService.schoolNameFor(semel)) ?? undefined;

    const connection = await this.prisma.householdConnection.upsert({
      where: { schoolCode_username: { schoolCode: semel, username } },
      create: {
        schoolCode: semel,
        schoolYear: year,
        username,
        encryptedPassword: this.encryption.encrypt(password),
        schoolName: resolvedSchoolName,
        upstreamUserId: login.data.credential?.userId,
        lastLoginAt: new Date(),
        active: true,
        userId,
        linkedByUserId: userId,
        linkedAt: new Date(),
        ...(login.newUniqueId ? { mashovUniqueId: login.newUniqueId } : {}),
        ...(enrolledYears ? { schoolYears: enrolledYears } : {}),
      },
      update: {
        schoolYear: year,
        encryptedPassword: this.encryption.encrypt(password),
        schoolName: resolvedSchoolName,
        upstreamUserId: login.data.credential?.userId,
        lastLoginAt: new Date(),
        active: true,
        userId,
        linkedByUserId: userId,
        linkedAt: new Date(),
        ...(login.newUniqueId ? { mashovUniqueId: login.newUniqueId } : {}),
        ...(enrolledYears ? { schoolYears: enrolledYears } : {}),
      },
    });

    const children = login.data.accessToken?.children ?? [];
    for (const child of children) {
      const fields = {
        privateName: child.privateName,
        familyName: child.familyName,
        fullName: `${child.privateName} ${child.familyName}`,
        classCode: child.classCode,
        classNum: child.classNum,
        gender: child.gender,
        groupsRaw: child.groups as unknown as import('@prisma/client').Prisma.InputJsonValue,
        isActive: true,
        lastSeenInRosterAt: new Date(),
        rawPayload: child as unknown as import('@prisma/client').Prisma.InputJsonValue,
        householdConnectionId: connection.id,
      };

      await this.prisma.student.upsert({
        where: { studentGuid: child.childGuid },
        create: { studentGuid: child.childGuid, ...fields },
        update: fields,
      });
    }

    // The visibility edge (ADR-0031). A child the other parent's connection
    // already lists gains a SECOND link here rather than having its stamp
    // taken over, which is what made linking evict the other parent's view.
    await linkStudentsToConnection(
      this.prisma,
      connection.id,
      children
        .map((child) => child.childGuid)
        .filter((guid): guid is string => typeof guid === 'string' && guid.length > 0),
    );

    const inactiveGuids = parseInactiveChildGuids(login.data.accessToken?.inactiveChildren);
    if (inactiveGuids.length > 0) {
      await this.prisma.student.updateMany({
        where: {
          studentGuid: { in: inactiveGuids },
          // The children this school lists, or unlinked ones. A school must
          // not be able to retire a child it does not list.
          ...connectionStudentWhere(connection.id),
        },
        data: { isActive: false },
      });
    }

    return connection.id;
  }

  /**
   * Rate limit, per user rather than per IP.
   *
   * This endpoint brute-forces upstream Mashov credentials from inside an
   * authenticated session, which is a capability sign-in's IP limit does not
   * cover. Same shape as AuthService.checkRateLimit.
   */
  private async checkRateLimit(userId: string): Promise<void> {
    const key = `ratelimit:school-link:${userId}`;
    const count = await this.redis.incr(key);
    if (count === 1) {
      await this.redis.expire(key, LINK_RATE_LIMIT_WINDOW_SECONDS);
    }
    if (count > LINK_RATE_LIMIT_MAX) {
      // 429, not 409. The frontend maps the `code`, so the Hebrew message is
      // unaffected -- but a throttle is not a conflict to anything keying off
      // the status, a proxy retry policy included. `AuthService` reaches the
      // same status via a bare Error its controller re-wraps; done here
      // instead, so the envelope the frontend keys on travels with it.
      throw new HttpException(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many attempts. Please try again in fifteen minutes.',
            details: [],
          },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Every school a household has connected, newest sign-in first.
   *
   * One method feeds both `GET /school-links` and `me.schools`: the badges on
   * every page need the cheap slice, the management screen needs the counts
   * and timestamps, and two implementations of "which schools are these"
   * would drift.
   */
  async listLinks(userId: string): Promise<SchoolLink[]> {
    const connections = await this.prisma.householdConnection.findMany({
      where: { userId, active: true },
      orderBy: [{ lastLoginAt: 'desc' }, { createdAt: 'asc' }],
    });

    if (connections.length === 0) return [];

    const labels = resolveSchoolLabels(connections);

    // Counted per connection in one grouped query rather than one per row,
    // over the visibility edge: "how many children does this school list for
    // me". The routing stamp would undercount a child the other parent's
    // connection happens to hold (ADR-0031).
    const counts = await this.prisma.studentConnection.groupBy({
      by: ['householdConnectionId'],
      where: {
        householdConnectionId: { in: connections.map((connection) => connection.id) },
        student: { isActive: true },
      },
      _count: { _all: true },
    });
    const countByConnection = new Map(
      counts.map((row) => [row.householdConnectionId, row._count._all]),
    );

    // `lastSyncAt` is the newest SUCCESSFUL run for that connection. A failed
    // run must not read as a finished sync: the UI shows "מסנכרן נתונים…"
    // while this is null, and a parent watching a school that cannot sync
    // should keep seeing that rather than a reassuring timestamp.
    const lastRuns = await this.prisma.syncRun.groupBy({
      by: ['householdConnectionId'],
      where: {
        status: 'success',
        householdConnectionId: { in: connections.map((connection) => connection.id) },
      },
      _max: { endedAt: true },
    });
    const lastSyncByConnection = new Map(
      lastRuns.map((row) => [row.householdConnectionId, row._max.endedAt]),
    );

    return connections.map((connection, index) => ({
      id: connection.id,
      semel: connection.schoolCode,
      schoolName: connection.schoolName ?? String(connection.schoolCode),
      shortLabel: labels.get(connection.id) ?? String(connection.schoolCode),
      schoolYear: connection.schoolYear,
      username: connection.username,
      childrenCount: countByConnection.get(connection.id) ?? 0,
      // The most recently used school. A display hint only: nothing reads it
      // for scoping, and since T14 deleted `me.connectedSchool` it is the one
      // place left that calls any school primary.
      isPrimary: index === 0,
      lastLoginAt: connection.lastLoginAt?.toISOString() ?? null,
      lastSyncAt: lastSyncByConnection.get(connection.id)?.toISOString() ?? null,
      active: connection.active,
      // A boolean, not the timestamp: the UI branches on it, and `undefined`
      // would render the banner's absence by accident rather than by decision.
      credentialStale: connection.credentialStaleAt !== null,
    }));
  }

  /** The same list, reduced to what a badge needs. */
  async listMeSchools(userId: string): Promise<MeSchool[]> {
    const links = await this.listLinks(userId);
    return links.map((link) => ({
      id: link.id,
      semel: link.semel,
      schoolName: link.schoolName,
      shortLabel: link.shortLabel,
      schoolYear: link.schoolYear,
      credentialStale: link.credentialStale,
    }));
  }
}

/** The slice of a login payload persisting a link needs. */
interface MashovLoginPayloadLike {
  credential?: { userId?: string };
  accessToken?: {
    schoolSettings?: { schoolName?: string };
    children?: Array<{
      childGuid: string;
      familyName: string;
      privateName: string;
      classCode: string;
      classNum: number;
      gender: string;
      groups: number[];
    }>;
    inactiveChildren?: unknown[];
    userSchoolYears?: number[];
  };
}

/** `inactiveChildren` is undocumented; accept every plausible element shape. */
function parseInactiveChildGuids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>;
        const guid = record.childGuid ?? record.guid ?? record.studentGuid;
        return typeof guid === 'string' ? guid : null;
      }
      return null;
    })
    .filter((guid): guid is string => Boolean(guid));
}

/**
 * Which TanStack query families each sync source feeds.
 *
 * `GET /api/v1/sync/data-version` reports, per base source, when that source
 * last synced successfully. This table turns "the `grades` timestamp moved"
 * into "invalidate `['child-grades']`" — so a parent coming back to a tab
 * refetches the one thing that changed instead of everything that might have.
 *
 * ## Pure on purpose
 *
 * No React, no `@/api` import. `lib/query-invalidation.ts` imports this, and
 * `hooks/useDataVersion.ts` imports both; an import of the hook from here
 * would close that loop. It is also why `DATA_VERSION_QUERY_KEY` lives here
 * rather than beside the hook: `useDashboard.test.tsx` mocks `@/api/sync` with
 * a partial factory, and a key constant exported from a hook module would drag
 * `fetchDataVersion` into that mock.
 *
 * ## The accepted residual
 *
 * `releases`, `schoolActivities` and the two lesson-plan families are rendered
 * from LIVE Mashov reads (`children.service.ts`), not from the tables their
 * sync tasks fill. Their sources do advance — on the `digest` and `full` sets —
 * so mapping them is right, and an invalidation of a live read is harmless.
 * But the converse does not hold: a live read can change upstream without any
 * source advancing, so the probe cannot promise freshness for those four.
 * Nothing here pretends otherwise.
 */

/** The base sources of `backend/src/sync/source-policy.ts`'s `SOURCE_POLICY`. */
export type DataSourceName =
  | 'students'
  | 'homework'
  | 'behavior'
  | 'mail_inbox'
  | 'mail_counts'
  | 'achvas'
  | 'releases'
  | 'schoolActivities'
  | 'grades'
  | 'message_board'
  | 'timetable'
  | 'bells'
  | 'groups'
  | 'lessons_count'
  | 'user_details'
  | 'daily_behave'
  | 'out_behave';

/**
 * A `queryKey[0]` root, or `root/leaf` for the `['child', guid, leaf]` shapes.
 *
 * Two shapes because the per-child cache uses two: most pages key on a
 * dedicated root (`['child-grades', guid]`), while `useStudentReleases` and
 * `useSchoolActivities` key on `['child', guid, '<leaf>']` — which a prefix
 * match on `['child']` cannot tell apart from each other.
 */
export type QueryFamilyId =
  | 'children'
  | 'child'
  | 'child-homework'
  | 'child-homework-detail'
  | 'child-behavior'
  | 'child-behavior-detail'
  | 'child-grades'
  | 'child-notices'
  | 'child-subjects'
  | 'child-timetable'
  | 'child-lesson-plans'
  | 'child-lesson-history'
  | 'child/releases'
  | 'child/school-activities'
  | 'conversations'
  | 'conversation'
  | 'mail-summary'
  | 'me'
  | 'profile'
  | 'dashboard'
  | 'source-health'
  | 'school-links';

export const DATA_VERSION_QUERY_KEY = ['data-version'] as const;

/**
 * Invalidated whenever `version` changes at all, whatever moved.
 *
 * Each of the three folds over many sources, so attributing them to individual
 * rows below would mean repeating all three on nearly every row: `dashboard`
 * aggregates homework, behaviour and mail; `source-health` reports per-source
 * freshness, so by construction it moves when any source does; `school-links`
 * carries the per-connection last-sync stamp the `/more` rows render.
 */
export const AGGREGATE_QUERY_FAMILIES = [
  'dashboard',
  'source-health',
  'school-links',
] as const satisfies readonly QueryFamilyId[];

export const SOURCE_QUERY_FAMILIES: Readonly<
  Record<DataSourceName, readonly QueryFamilyId[]>
> = {
  // `me.schools` and `childrenCount` move with the roster, and `['child', guid]`
  // carries the child's own name and class.
  students: ['children', 'me', 'child'],
  // `children` and `child` both carry `recentHomeworkCount`.
  homework: ['child-homework', 'child-homework-detail', 'children', 'child'],
  // `children` and `child` both carry the three behaviour counts.
  behavior: ['child-behavior', 'child-behavior-detail', 'children', 'child'],
  // Not a page read of its own: `BehaviorClassifierService` consumes the
  // taxonomy at sync time, so a new code RE-LABELS behaviour rows that already
  // exist. The behaviour views are the only thing that shows the difference.
  achvas: ['child-behavior', 'child-behavior-detail'],
  grades: ['child-grades'],
  message_board: ['child-notices'],
  // `conversation` included deliberately: a synced thread can gain a reply, so
  // an open thread view is as stale as the list that links to it.
  mail_inbox: ['conversations', 'conversation', 'mail-summary'],
  // Unread totals drive the header badge and the inbox filter chips.
  mail_counts: ['mail-summary', 'conversations'],
  timetable: ['child-timetable'],
  // The grid renders its period times from the bell schedule.
  bells: ['child-timetable'],
  groups: ['child-subjects', 'child-lesson-plans', 'child-lesson-history'],
  lessons_count: ['child-subjects', 'child-lesson-plans', 'child-lesson-history'],
  releases: ['child/releases'],
  schoolActivities: ['child/school-activities'],
  user_details: ['me', 'profile'],
  // Flag-gated off (`FEATURE_DAILY_BEHAVE`/`FEATURE_OUT_BEHAVE`) and writing
  // into `behavior_item` like `behavior` does. Mapped anyway, so turning the
  // flag on cannot silently leave a source whose writes nothing revalidates.
  daily_behave: ['child-behavior', 'child-behavior-detail', 'children', 'child'],
  out_behave: ['child-behavior', 'child-behavior-detail', 'children', 'child'],
};

/**
 * Query roots no sync source governs, each with the reason it is exempt.
 *
 * The honesty test in this module's spec requires every root the app queries
 * to be either in the table above, in the aggregates, or here — so a new
 * content hook fails the build until somebody decides which source feeds it.
 */
export const UNVERSIONED_QUERY_ROOTS: Readonly<Record<string, string>> = {
  schools: 'The public school directory. Identical for every visitor and not household data.',
  'sync-status': 'The live refresh envelope. Has its own poll, and is the authority the probe defers to.',
  'data-version': 'The probe itself. Revalidating it from its own answer would be a loop.',
  'sign-in-session-probe': 'A one-shot resume check on the sign-in page, before any session exists.',
  'telegram-link': 'Polls the Telegram link wizard, which resolves from a bot callback and not from a sync.',
  digest: 'Telegram digest recipients. Configured by the parent in the app; Mashov never writes them.',
  attachment: 'A blob cache keyed by the attachment href, whose bytes are immutable once fetched.',
  'admin-feedback': 'The admin feedback queue. Written by users through our own API, not synced.',
  'admin-feedback-detail': 'One row of the admin feedback queue; see admin-feedback.',
};

/** `'child/releases'` -> `'child'`; a plain family is its own root. */
export function rootOfFamily(family: QueryFamilyId): string {
  return family.split('/')[0];
}

/** A TanStack `QueryFilters`-compatible selector. Structural on purpose. */
export interface FamilyQueryFilter {
  queryKey?: readonly unknown[];
  predicate?: (query: { readonly queryKey: readonly unknown[] }) => boolean;
}

/**
 * The declared `root/leaf` families, grouped by root.
 *
 * Built from the family ids themselves so it cannot fall behind them.
 */
const LEAVES_BY_ROOT: ReadonlyMap<string, readonly string[]> = (() => {
  const byRoot = new Map<string, string[]>();
  const all = [...Object.values(SOURCE_QUERY_FAMILIES).flat(), ...AGGREGATE_QUERY_FAMILIES];
  for (const family of all) {
    const slash = family.indexOf('/');
    if (slash === -1) continue;
    const root = family.slice(0, slash);
    const leaves = byRoot.get(root) ?? [];
    if (!leaves.includes(family.slice(slash + 1))) leaves.push(family.slice(slash + 1));
    byRoot.set(root, leaves);
  }
  return byRoot;
})();

/**
 * `'child-grades'` becomes a prefix match; `'child/releases'` becomes a
 * predicate, because `['child']` prefix-matches every per-child key.
 *
 * The plain-root case is a prefix match and not an exact one:
 * `['child-homework', guid, page, status]` has four segments, and there is one
 * cache entry per page and per status filter. Only a prefix reaches them all.
 *
 * The exception is a root that has leaf families of its own. A plain
 * `['child']` prefix match ALSO matches `['child', guid, 'releases']`, so a
 * full invalidation reached that query from two families -- and because
 * `invalidateQueries` refetches with `cancelRefetch`, the second one cancelled
 * the first one's request in flight and issued it again. Two requests per
 * refresh for each live-read page, observed in the browser, not inferred.
 * Every family must match a given key at most once.
 */
export function familyMatcher(family: QueryFamilyId): FamilyQueryFilter {
  const slash = family.indexOf('/');
  if (slash === -1) {
    const leaves = LEAVES_BY_ROOT.get(family);
    if (!leaves) return { queryKey: [family] };
    return {
      predicate: (query) =>
        query.queryKey[0] === family && !leaves.includes(query.queryKey[2] as string),
    };
  }

  const root = family.slice(0, slash);
  const leaf = family.slice(slash + 1);
  return {
    predicate: (query) => query.queryKey[0] === root && query.queryKey[2] === leaf,
  };
}

/** Every family a sync can move, aggregates included. Order is stable. */
export function allContentQueryFamilies(): QueryFamilyId[] {
  const seen = new Set<QueryFamilyId>();
  for (const families of Object.values(SOURCE_QUERY_FAMILIES)) {
    for (const family of families) seen.add(family);
  }
  for (const family of AGGREGATE_QUERY_FAMILIES) seen.add(family);
  return [...seen];
}

function isKnownSource(name: string): name is DataSourceName {
  return Object.prototype.hasOwnProperty.call(SOURCE_QUERY_FAMILIES, name);
}

/**
 * The sources whose newest successful sync moved between two answers.
 *
 * A source **newly present** counts as changed: linking a school adds sources
 * whose data the client has never seen. A source that DISAPPEARS does not —
 * that is an unlink, and `invalidateHouseholdScopedQueries` owns it, because
 * the right response there is to evict the per-child caches, not refetch them.
 *
 * A source name this client does not know is ignored rather than guessed at: a
 * newer backend may report one, and there is nothing useful to invalidate for
 * a family that does not exist yet.
 */
export function changedSources(
  previous: Readonly<Record<string, string | null>>,
  next: Readonly<Record<string, string | null>>,
): DataSourceName[] {
  const changed: DataSourceName[] = [];
  for (const [name, stamp] of Object.entries(next)) {
    if (!isKnownSource(name) || stamp === null) continue;
    if (previous[name] !== stamp) changed.push(name);
  }
  return changed;
}

/** The union of the families these sources feed, each listed once. */
export function queryFamiliesForSources(sources: readonly string[]): QueryFamilyId[] {
  const seen = new Set<QueryFamilyId>();
  for (const source of sources) {
    if (!isKnownSource(source)) continue;
    for (const family of SOURCE_QUERY_FAMILIES[source]) seen.add(family);
  }
  return [...seen];
}

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_QUERY_FAMILIES,
  SOURCE_QUERY_FAMILIES,
  UNVERSIONED_QUERY_ROOTS,
  allContentQueryFamilies,
  changedSources,
  familyMatcher,
  queryFamiliesForSources,
  rootOfFamily,
  type QueryFamilyId,
} from './data-version-map';

/**
 * The honesty tests below walk the tree instead of asserting a hand-written
 * list, because a hand-written list is exactly what rots. The pattern is the
 * one `SignInPageClient.test.tsx`'s "is the only place in the app that points
 * at web.mashov.info" and `app/globals.test.ts` already use.
 */
const SRC = resolve('src');

function sourceFiles(dir: string = SRC): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.test\.tsx?$/.test(entry.name)) continue;
    out.push(full);
  }
  return out;
}

/**
 * `NAME` -> the first element of the key literal it resolves to, for the two
 * shapes the app uses to name a key away from its `useQuery` call: a `const`
 * holding the array (`DIGEST_RECIPIENTS_KEY`) and a factory returning one
 * (`telegramLinkQueryKey`).
 */
function keyFactoryRoots(files: readonly string[]): Map<string, string> {
  const byName = new Map<string, string>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/const\s+([A-Z][A-Z0-9_]*)\s*=\s*\[\s*'([^']+)'/g)) {
      byName.set(m[1], m[2]);
    }
    for (const m of text.matchAll(
      /function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)[^{]*\{\s*return\s*\[\s*'([^']+)'/g,
    )) {
      byName.set(m[1], m[2]);
    }
  }
  return byName;
}

/** The top-level elements of a bracketed key literal, as written. */
function literalElements(literal: string): string[] {
  const inner = literal.slice(1, -1);
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of inner) {
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    if ('([{'.includes(ch)) depth += 1;
    if (')]}'.includes(ch)) depth -= 1;
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function quoted(element: string | undefined): string | null {
  const m = element ? /^'([^']+)'$/.exec(element) : null;
  return m ? m[1] : null;
}

/**
 * Every family the app actually QUERIES — `useQuery`/`useInfiniteQuery` only,
 * never an `invalidateQueries` call. The distinction is the whole point: an
 * invalidation of a key nothing queries is a silent no-op that reads as
 * coverage, which is how the dead `['feed']` key survived review.
 */
function queriedFamilies(): Map<string, string[]> {
  const files = sourceFiles();
  const factories = keyFactoryRoots(files);
  const found = new Map<string, string[]>();

  const record = (family: string, file: string): void => {
    const where = found.get(family) ?? [];
    where.push(relative(SRC, file));
    found.set(family, where);
  };

  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    // The optional `<T>` is `useMe`'s: `useQuery<AppUser>({ ... })`.
    for (const call of text.matchAll(/use(?:Infinite)?Query(?:<[^(]*?>)?\(\s*\{/g)) {
      const after = text.slice(call.index);
      const key = /queryKey:\s*(\[[^\]]*\]|[A-Za-z_$][\w$]*(?:\([^)]*\))?)/.exec(after);
      if (!key) continue;
      const written = key[1];

      if (!written.startsWith('[')) {
        const name = /^([A-Za-z_$][\w$]*)/.exec(written)?.[1] ?? '';
        const root = factories.get(name);
        if (root) record(root, file);
        continue;
      }

      const elements = literalElements(written);
      const root = quoted(elements[0]);
      if (!root) continue;
      // The `['child', guid, 'releases']` shape: the leaf is what identifies
      // the family, since the root is shared with `useChild` itself.
      const leaf = elements.length >= 3 ? quoted(elements[2]) : null;
      record(leaf ? `${root}/${leaf}` : root, file);
    }
  }
  return found;
}

const GOVERNED: readonly QueryFamilyId[] = allContentQueryFamilies();

describe('data-version-map honesty', () => {
  it('finds the app\'s queries at all, so the three assertions below cannot pass vacuously', () => {
    // Every other honesty assertion is a subset check against this walk. If a
    // refactor broke the regexes the walk would return nothing and all three
    // would pass while asserting nothing at all. This is the floor: today the
    // app queries ~30 distinct families.
    const queried = queriedFamilies();

    expect(queried.size).toBeGreaterThan(20);
    expect([...queried.keys()]).toContain('child-grades');
    expect([...queried.keys()]).toContain('child/releases');
    expect([...queried.keys()]).toContain('me');
  });

  it('maps only families that some hook actually queries', () => {
    const queried = new Set(queriedFamilies().keys());
    const phantom = GOVERNED.filter((family) => !queried.has(family));

    expect(phantom).toEqual([]);
  });

  it('accounts for every query root the app has, as governed or as unversioned', () => {
    const roots = new Set([...queriedFamilies().keys()].map((f) => f.split('/')[0]));
    const accounted = new Set<string>([
      ...GOVERNED.map(rootOfFamily),
      ...Object.keys(UNVERSIONED_QUERY_ROOTS),
    ]);
    const orphans = [...roots].filter((root) => !accounted.has(root)).sort();

    expect(orphans).toEqual([]);
  });

  it('gives every unversioned root a written reason', () => {
    const blank = Object.entries(UNVERSIONED_QUERY_ROOTS)
      .filter(([, reason]) => reason.trim().length < 20)
      .map(([root]) => root);

    expect(blank).toEqual([]);
  });

  it('never declares a root both governed and unversioned', () => {
    const governedRoots = new Set(GOVERNED.map(rootOfFamily));
    const both = Object.keys(UNVERSIONED_QUERY_ROOTS).filter((root) => governedRoots.has(root));

    expect(both).toEqual([]);
  });

  it('gives every known base source a query-family entry', () => {
    // Named, not counted. A count taken from the map it is checking only
    // restates the map: renaming a source, or swapping one for another, keeps
    // the length at 17 and says nothing. This list is transcribed from
    // `backend/src/sync/source-policy.ts`'s SOURCE_POLICY, so the client
    // learning about a source the server does not have — or missing one it
    // does — fails here.
    expect(Object.keys(SOURCE_QUERY_FAMILIES).sort()).toEqual([
      'achvas',
      'behavior',
      'bells',
      'daily_behave',
      'grades',
      'groups',
      'homework',
      'lessons_count',
      'mail_counts',
      'mail_inbox',
      'message_board',
      'out_behave',
      'releases',
      'schoolActivities',
      'students',
      'timetable',
      'user_details',
    ]);
    for (const [source, families] of Object.entries(SOURCE_QUERY_FAMILIES)) {
      expect(families.length, `${source} maps to no family`).toBeGreaterThan(0);
    }
  });

  it('includes the aggregates in the all-content set', () => {
    for (const family of AGGREGATE_QUERY_FAMILIES) {
      expect(GOVERNED).toContain(family);
    }
  });

  /**
   * `['child', guid]` and `['children']` render the same four counts --
   * `ChildSummary` and `ChildListItem` both carry `recentHomeworkCount`,
   * `recentBehaviorCount`, `positiveBehaviorCount` and `neutralBehaviorCount`.
   * A row that revalidates one and not the other leaves the workspace header
   * showing a count the list has already corrected, which is the shape of the
   * bug `invalidateFeedItemState` shipped with.
   */
  it('revalidates the per-child workspace on every row that revalidates the household list', () => {
    for (const [source, families] of Object.entries(SOURCE_QUERY_FAMILIES)) {
      if (!families.includes('children')) continue;
      expect(families, `${source} maps 'children' without 'child'`).toContain('child');
    }
  });

  /**
   * The aggregates are added to the per-source families at every call site, so
   * a source row naming one would hand the same query two matching families --
   * the overlap `familyMatcher`'s docblock records as an observed double
   * fetch. Asserting disjointness here is what stops a natural edit (the
   * dashboard does count homework) reintroducing it.
   */
  it('never names an aggregate family on a per-source row', () => {
    for (const [source, families] of Object.entries(SOURCE_QUERY_FAMILIES)) {
      for (const aggregate of AGGREGATE_QUERY_FAMILIES) {
        expect(families, `${source} names the aggregate '${aggregate}'`).not.toContain(aggregate);
      }
    }
  });
});

describe('changedSources', () => {
  const base: Record<string, string> = {
    grades: '2026-11-29T08:00:00.000Z',
    homework: '2026-11-29T08:00:00.000Z',
  };

  it('returns nothing when every timestamp is identical', () => {
    expect(changedSources(base, { ...base })).toEqual([]);
  });

  it('returns only the source whose timestamp moved', () => {
    const next = { ...base, grades: '2026-11-29T09:00:00.000Z' };

    expect(changedSources(base, next)).toEqual(['grades']);
  });

  it('treats a source that appears for the first time as changed', () => {
    const next = { ...base, message_board: '2026-11-29T09:00:00.000Z' };

    expect(changedSources(base, next)).toEqual(['message_board']);
  });

  it('treats a source that disappears as unchanged', () => {
    const next = { homework: base.homework };

    expect(changedSources(base, next)).toEqual([]);
  });

  it('ignores a source name this client does not know', () => {
    const next = { ...base, something_new: '2026-11-29T09:00:00.000Z' };

    expect(changedSources(base, next)).toEqual([]);
  });

  it('ignores a source reported as null', () => {
    expect(changedSources(base, { ...base, grades: null })).toEqual([]);
  });

  it('reports every source on a first answer against an empty baseline', () => {
    expect(changedSources({}, base).sort()).toEqual(['grades', 'homework']);
  });
});

describe('queryFamiliesForSources', () => {
  it('unions the families of several sources without repeating one', () => {
    const families = queryFamiliesForSources(['homework', 'behavior']);

    expect(families).toContain('children');
    expect(families.filter((f) => f === 'children')).toHaveLength(1);
  });

  it('maps grades to the grades family alone', () => {
    expect(queryFamiliesForSources(['grades'])).toEqual(['child-grades']);
  });

  it('maps mail_inbox to the thread, list and summary families', () => {
    expect(queryFamiliesForSources(['mail_inbox']).sort()).toEqual([
      'conversation',
      'conversations',
      'mail-summary',
    ]);
  });

  it('ignores a source it has no entry for', () => {
    expect(queryFamiliesForSources(['not_a_source'])).toEqual([]);
  });
});

describe('familyMatcher', () => {
  it('matches a plain root by query-key prefix', () => {
    expect(familyMatcher('child-grades')).toEqual({ queryKey: ['child-grades'] });
  });

  it('matches the per-child releases shape by predicate, not by prefix', () => {
    const filter = familyMatcher('child/releases');
    const predicate = filter.predicate;
    if (!predicate) throw new Error('expected a predicate for a leaf family');

    expect(predicate({ queryKey: ['child', 'guid-1', 'releases'] })).toBe(true);
    expect(predicate({ queryKey: ['child', 'guid-1', 'school-activities'] })).toBe(false);
    expect(predicate({ queryKey: ['child', 'guid-1'] })).toBe(false);
  });
});

describe('rootOfFamily', () => {
  it('returns the leaf family root', () => {
    expect(rootOfFamily('child/releases')).toBe('child');
  });

  it('returns a plain family unchanged', () => {
    expect(rootOfFamily('child-grades')).toBe('child-grades');
  });
});

'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AppShell } from '@/components/layout/AppShell';
import { SourceHealthList } from '@/components/more/SourceHealthList';
import { ContentFreshnessCard } from '@/components/more/ContentFreshnessCard';
import { ProfileCard } from '@/components/more/ProfileCard';
import { SchoolLinksCard } from '@/components/more/SchoolLinksCard';
import { TelegramCard } from '@/components/more/TelegramCard';
import { LoadingState } from '@/components/ui/LoadingState';
import { ErrorState } from '@/components/ui/ErrorState';
import { ConfirmDialog } from '@/components/more/ConfirmDialog';
import { useSourceHealth, useProfile, useSyncStatus } from '@/hooks/useSettings';
import { useSyncRefresh } from '@/hooks/useDashboard';
import { useSchoolLinks } from '@/hooks/useSchoolLinks';
import { useChildren } from '@/hooks/useChildren';
import {
  useDigestRecipients,
  useUpdateDigestRecipient,
} from '@/hooks/useDigestRecipients';
import { useDisconnectTelegram } from '@/hooks/useTelegramLink';
import { useMe } from '@/hooks/useAuth';
import { deleteAllSchoolLinks, deleteSchoolLink } from '@/api/schoolLinks';
import { ApiError } from '@/api/client';
import {
  SCHOOL_LINK_FALLBACK_MESSAGE,
  schoolLinkErrorMessage,
} from '@/lib/school-link-errors';
import {
  invalidateAllHouseholdContent,
  invalidateHouseholdScopedQueries,
} from '@/lib/query-invalidation';
import { useSelectedChild } from '@/hooks/useSelectedChild';
import type { ChildrenResponse, SchoolLink } from '@/types/api';
import { signOut } from '@/api/auth';

// Set for every real build by next.config.ts, which derives it from
// APP_VERSION or frontend/package.json. The fallback is for environments that
// do not load the Next config at all, such as the vitest component tests.
const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || '1.0.0';

export default function MorePage() {
  const router = useRouter();
  const queryClient = useQueryClient();

  const { data: health, isLoading: healthLoading, isError: healthError } = useSourceHealth();

  // Which source rows should spin. A refresh can be started from anywhere --
  // the header menu is the usual place -- so the trigger is the cross-component
  // `isPending` from `useSyncRefresh`, and `/sync/status` is what turns that
  // single boolean into per-row detail.
  const sync = useSyncRefresh();
  const [syncRunning, setSyncRunning] = useState(false);
  const { data: syncStatus, isError: syncStatusError } = useSyncStatus(
    sync.isPending || syncRunning,
  );
  // The poll outlives the mutation: `POST /sync/refresh` returns as soon as the
  // work is queued, so without this the rows would stop spinning while the
  // fetches were still running.
  const statusPhase = syncStatus?.phase;
  useEffect(() => {
    setSyncRunning(statusPhase === 'running');
  }, [statusPhase]);

  /**
   * A sync just finished while this page was the thing watching it.
   *
   * Needed ALONGSIDE `useSyncRefresh`'s own `onSuccess` for the reason above:
   * the poll outlives the mutation, so a refresh started from the header menu
   * settles here, after the mutation has already resolved and invalidated.
   *
   * Keyed on LEFT `running`, not on "became `idle`": `SyncStatusPhase` settles
   * on `success`, `partial`, `failed` or `unknown` as well, and `partial` --
   * where a source failed -- is exactly when the cache is most likely to
   * disagree with the database. The ref is also the only thing that
   * distinguishes "a sync just finished" from "this page mounted while nothing
   * was happening".
   */
  const wasRunningRef = useRef(false);
  useEffect(() => {
    if (statusPhase === 'running') {
      wasRunningRef.current = true;
      return;
    }
    if (!wasRunningRef.current) return;
    wasRunningRef.current = false;
    void invalidateAllHouseholdContent(queryClient);
  }, [statusPhase, queryClient]);

  /**
   * The base source ids to spin.
   *
   * The fallback matters: when `/sync/status` is unreachable, or answers
   * `unknown` because Redis could not be read, a refresh IS in flight and we
   * simply cannot say which part of it. Spinning every row is honest;
   * spinning none makes a working feature look broken.
   */
  const syncingSources = useMemo((): Set<string> | undefined => {
    if (!sync.isPending && statusPhase !== 'running') return undefined;

    const running = (syncStatus?.tasks ?? [])
      .filter((task) => task.status === 'running')
      .map((task) => task.source ?? task.task);

    if (!syncStatusError && statusPhase === 'running' && running.length > 0) {
      return new Set(running);
    }
    // No per-task detail to go on -- spin everything we are showing.
    return new Set((health?.sources ?? []).map((entry) => entry.source.split(':')[0]));
  }, [sync.isPending, statusPhase, syncStatus, syncStatusError, health]);
  const { data: profiles } = useProfile();
  const { data: me } = useMe();
  const { data: schoolLinks } = useSchoolLinks();
  const { data: childrenResponse } = useChildren();
  const { data: digestRecipients } = useDigestRecipients();
  const { selectedChildGuid, setSelectedChildGuid } = useSelectedChild();

  // Disconnect confirm modal
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);
  // What went wrong with the last bulk disconnect, shown inside its modal.
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  /** Open or close the bulk modal, always clearing the last error with it. */
  const showDisconnect = (open: boolean) => {
    setDisconnectError(null);
    setShowDisconnectConfirm(open);
  };
  // The single school a per-row "ניתוק" is asking about, or null.
  const [pendingUnlink, setPendingUnlink] = useState<SchoolLink | null>(null);
  // What went wrong with the last unlink, shown inside the modal.
  const [unlinkError, setUnlinkError] = useState<string | null>(null);

  /**
   * Open or close the per-row modal, always clearing the last error with it.
   *
   * Every path in and out goes through here. A message left behind would greet
   * the next attempt as a failure that has not happened yet.
   */
  const showUnlink = (link: SchoolLink | null) => {
    setUnlinkError(null);
    setPendingUnlink(link);
  };

  // The Telegram disconnect confirm modal, and what went wrong with the last
  // attempt. Paired, and only ever changed together through the helper below --
  // the same discipline showUnlink and showDisconnect enforce, because a
  // message left behind would greet the next attempt as a failure that has not
  // happened yet.
  const [showTelegramConfirm, setShowTelegramConfirm] = useState(false);
  const [telegramDisconnectError, setTelegramDisconnectError] = useState<string | null>(null);

  /** Open or close the Telegram modal, always clearing the last error with it. */
  const showTelegramDisconnect = (open: boolean) => {
    setTelegramDisconnectError(null);
    setShowTelegramConfirm(open);
  };

  // What went wrong with the last per-child toggle, shown inside the card.
  const [telegramToggleError, setTelegramToggleError] = useState<string | null>(null);

  // `undefined` -- ['school-links'] not resolved yet -- takes the PLURAL
  // branch. Being told "all schools will be deleted" with one school linked is
  // merely odd; the reverse tells a two-school household it is disconnecting
  // its only school while `deleteAllSchoolLinks` wipes both. The old
  // `pendingUnlink &&` term was dead: the per-row modal only opens above one
  // school.
  // `undefined` -- ['school-links'] not resolved yet -- takes the PLURAL
  // branch, and it drives every word of the bulk disconnect: the label, the
  // modal's heading and its body. Being told "all schools will be deleted"
  // with one school linked is merely odd; the reverse tells a two-school
  // household it is disconnecting its only school while `deleteAllSchoolLinks`
  // wipes both. The old `pendingUnlink &&` term was dead -- the per-row modal
  // only opens above one school -- and the old `?? 1` default was the half
  // that was wrong.
  const isLastSchool = schoolLinks !== undefined && schoolLinks.length <= 1;

  const disconnectMutation = useMutation({
    mutationFn: deleteAllSchoolLinks,
    onSuccess: () => {
      // The household has no schools left, so every cached answer is about
      // data that no longer exists. `clear()` is right here and nowhere else.
      queryClient.clear();
      router.push('/auth/sign-in');
    },
    // The other half of T13 finding 6's terminal state. This mutation had no
    // `onError` either, and its confirm button closed the modal BEFORE firing
    // — so a failure left nothing at all on screen and a parent believing they
    // had disconnected while still signed in with every school linked. It is
    // the path a one-school household takes: `SchoolLinksCard`'s per-row
    // "ניתוק" routes here whenever only one school is linked, which is the very
    // button the finding was raised against.
    onError: (err) => {
      if (err instanceof ApiError) {
        const code = (err.body as { error?: { code?: string } })?.error?.code;
        setDisconnectError(schoolLinkErrorMessage(code));
        return;
      }
      setDisconnectError(SCHOOL_LINK_FALLBACK_MESSAGE);
    },
  });

  const unlinkOneMutation = useMutation({
    mutationFn: (link: SchoolLink) => deleteSchoolLink(link.id),
    onSuccess: (_result, link) => {
      // The removed school's children are captured BEFORE invalidating,
      // because afterwards the cache no longer knows which children were
      // whose -- and a selected child who has just been deleted would leave
      // the workspace pointed at a guid that now 404s.
      const children = queryClient.getQueryData<ChildrenResponse>(['children']);
      const removedGuids = (children?.data ?? [])
        .filter((child) => child.schoolId === link.id)
        .map((child) => child.studentGuid);
      if (selectedChildGuid && removedGuids.includes(selectedChildGuid)) {
        setSelectedChildGuid(null);
      }

      // Invalidated, never cleared: the parent still has a household and the
      // shell renders from ['me'], so clearing would flash it through null.
      invalidateHouseholdScopedQueries(queryClient);
      showUnlink(null);
    },
    // T13 finding 6, the settled half: there was no `onError` at all, so a
    // failed unlink left the modal open, the confirm button re-enabled and
    // nothing on screen — the terminal state the parent was left in after
    // their retry 404'd.
    onError: (err) => {
      // A 404 means the school is already gone, which is the outcome the
      // parent asked for. Not a failure to report at them.
      if (err instanceof ApiError && err.status === 404) {
        invalidateHouseholdScopedQueries(queryClient);
        showUnlink(null);
        return;
      }
      if (err instanceof ApiError) {
        const code = (err.body as { error?: { code?: string } })?.error?.code;
        setUnlinkError(schoolLinkErrorMessage(code));
        return;
      }
      setUnlinkError(SCHOOL_LINK_FALLBACK_MESSAGE);
    },
  });

  const telegramToggleMutation = useUpdateDigestRecipient();
  const telegramDisconnectMutation = useDisconnectTelegram();

  const signOutMutation = useMutation({
    mutationFn: signOut,
    onSuccess: () => {
      queryClient.clear();
      router.push('/auth/sign-in');
    },
    onError: () => {
      queryClient.clear();
      router.push('/auth/sign-in');
    },
  });

  return (
    <AppShell>
      <div data-testid="more-page" className="page-shell space-y-7">
        <header className="page-header">
          {/* Visible title lives in the app header; see AppHeader. */}
          <h1 className="sr-only">עוד</h1>
        </header>

        {/*
          One column on a phone, content plus an aside at lg. Sync state goes
          to the aside: it is status, not something a parent came here to
          change. In RTL the `1fr` track is the right-hand column, so the
          main column -- schools, parent details, Telegram -- is the one the
          eye starts on.

          The account actions and the version line sit in a THIRD child that
          spans both columns at lg, rather than at the end of the main column.
          `.split-pane` is `grid-cols-1` below lg, so a two-child layout stacks
          the aside AFTER them -- putting sync status below
          "ניתוק מכל בתי הספר" and below the version footer on every phone.
          Three children keep the destructive actions and the version line last
          on a phone and still give the desktop its aside.
        */}
        <div className="split-pane">
          <div className="space-y-7">
            {/* Connected schools */}
            {schoolLinks && schoolLinks.length > 0 && (
              <section>
                <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  {schoolLinks.length === 1 ? 'בית ספר מחובר' : 'בתי ספר מחוברים'}
                </h2>
                <SchoolLinksCard
                  links={schoolLinks}
                  onUnlink={(link) =>
                    // The last school is the sign-out-and-wipe case, so it routes
                    // to the bulk confirm, which says so.
                    schoolLinks.length <= 1 ? showDisconnect(true) : showUnlink(link)
                  }
                />
              </section>
            )}

            {/* Profile -- one card per linked school. `upstreamUserId` is a
                per-school id, so a two-school parent has two sets of contact
                details and both are current; one card captioned with one school
                and filled from the other is B4. */}
            {profiles && profiles.length > 0 && (
              <section>
                <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  {profiles.length === 1 ? 'פרטי הורה' : 'פרטי הורה לפי בית ספר'}
                </h2>
                <div className="space-y-3">
                  {profiles.map((profile) => (
                    <ProfileCard key={profile.householdConnectionId} profile={profile} />
                  ))}
                </div>
              </section>
            )}

            {/* Telegram updates. In the main column, not the aside: picking
                which children get a digest is something a parent comes here
                to CHANGE, which is what this column is for -- the aside is
                for status they only read. */}
            <section>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                עדכונים בטלגרם
              </h2>
              <TelegramCard
                recipients={digestRecipients ?? []}
                allChildren={childrenResponse?.data ?? []}
                pendingToggleId={
                  telegramToggleMutation.isPending
                    ? (telegramToggleMutation.variables?.id ?? null)
                    : null
                }
                toggleError={telegramToggleError}
                onToggle={(id, enabled) => {
                  setTelegramToggleError(null);
                  telegramToggleMutation.mutate(
                    { id, enabled },
                    {
                      onError: () =>
                        setTelegramToggleError('לא הצלחנו לעדכן את ההגדרה. נסו שוב בעוד רגע.'),
                    },
                  );
                }}
                onDisconnect={() => showTelegramDisconnect(true)}
              />
            </section>
          </div>

          {/* Deliberately not sticky: with Telegram moved to the main
              column this holds sync status alone, and a lone status card
              riding down the page while the content scrolls past it drew the
              eye to the one thing here nobody came to read. */}
          <aside className="space-y-7">
            {/* Source health */}
            <section>
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                מצב סנכרון
              </h2>
              {healthLoading && <LoadingState message="טוען..." />}
              {healthError && <ErrorState />}
              {health && (
                <div className="space-y-3">
                  <ContentFreshnessCard contentFreshness={health.contentFreshness} />
                  <SourceHealthList
                    sources={health.sources}
                    syncingSources={syncingSources}
                    isSyncing={sync.isPending || syncRunning}
                    onSync={() => sync.mutate()}
                  />
                </div>
              )}
            </section>

          </aside>

          {/* Spans both columns at lg; last on a phone, which is where the
              destructive actions and the version line belong. */}
          <div className="space-y-7 lg:col-span-2">
            {/* Account actions */}
            <section className="space-y-3">
              <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                חשבון
              </h2>
              <button
                data-testid="settings-signout-btn"
                onClick={() => signOutMutation.mutate()}
                disabled={signOutMutation.isPending}
                className="w-full rounded-xl border border-border px-4 py-3 text-sm font-medium text-foreground hover:bg-accent/50 transition-colors disabled:opacity-60"
              >
                {signOutMutation.isPending ? 'מתנתק...' : 'התנתקות'}
              </button>
              <button
                data-testid="settings-disconnect-btn"
                onClick={() => showDisconnect(true)}
                className="w-full rounded-xl border border-destructive/40 px-4 py-3 text-sm font-medium text-destructive hover:bg-destructive/5 transition-colors"
              >
                {isLastSchool ? 'ניתוק מבית הספר' : 'ניתוק מכל בתי הספר'}
              </button>
            </section>

            {/* App info */}
            <section>
              <p className="text-xs text-muted-foreground text-center">
                מרכז הורים · גרסה {APP_VERSION}
              </p>
            </section>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingUnlink)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) showUnlink(null);
        }}
        testId="settings-unlink-modal"
        titleId="unlink-modal-title"
        title={pendingUnlink ? `לנתק את "${pendingUnlink.schoolName}"?` : ''}
        description={
          pendingUnlink ? (
            <>
              {/* The blast radius, named. The old copy said "כל המידע יימחק",
                  which is now a lie: the other school's data stays. */}
              {`יימחקו כל הנתונים של ${childrenPhrase(pendingUnlink.childrenCount)} בבית הספר הזה — שיעורי בית, התנהגות, הודעות ודואר.`}
              {remainingSchoolsPhrase(schoolLinks ?? [], pendingUnlink)}
            </>
          ) : null
        }
        error={unlinkError}
        errorTestId="settings-unlink-error"
        cancelTestId="settings-unlink-cancel-btn"
        confirmTestId={`settings-unlink-confirm-btn-${pendingUnlink?.semel ?? ''}`}
        confirmLabel="ניתוק"
        pendingLabel="מנתק..."
        isPending={unlinkOneMutation.isPending}
        onConfirm={() => {
          if (pendingUnlink) unlinkOneMutation.mutate(pendingUnlink);
        }}
      />

      <ConfirmDialog
        open={showTelegramConfirm}
        onOpenChange={showTelegramDisconnect}
        testId="telegram-disconnect-modal"
        titleId="telegram-disconnect-modal-title"
        title="לנתק את העדכונים בטלגרם?"
        description="נפסיק לשלוח עדכונים על כל הילדים, והחיבור לטלגרם יימחק. אפשר לחבר מחדש בכל שלב."
        error={telegramDisconnectError}
        errorTestId="telegram-disconnect-error"
        cancelTestId="telegram-disconnect-cancel-btn"
        confirmTestId="telegram-disconnect-confirm-btn"
        confirmLabel="ניתוק"
        pendingLabel="מנתק..."
        isPending={telegramDisconnectMutation.isPending}
        onConfirm={() => {
          setTelegramDisconnectError(null);
          telegramDisconnectMutation.mutate(undefined, {
            onSuccess: () => showTelegramDisconnect(false),
            onError: () =>
              setTelegramDisconnectError('לא הצלחנו לנתק כרגע. נסו שוב בעוד רגע.'),
          });
        }}
      />

      <ConfirmDialog
        open={showDisconnectConfirm}
        onOpenChange={showDisconnect}
        titleId="disconnect-modal-title"
        title={isLastSchool ? 'ניתוק מבית הספר' : 'ניתוק מכל בתי הספר'}
        description={
          isLastSchool
            ? 'זה בית הספר היחיד המחובר. ניתוק שלו ימחק את כל המידע ויוציא אותך מהחשבון.'
            : 'יימחקו כל הנתונים של כל בתי הספר, ותצאו מהחשבון.'
        }
        error={disconnectError}
        errorTestId="settings-disconnect-error"
        cancelTestId="settings-disconnect-cancel-btn"
        confirmTestId="settings-disconnect-confirm-btn"
        confirmLabel="נתק"
        pendingLabel="מנתק..."
        isPending={disconnectMutation.isPending}
        // Deliberately does NOT close first. The success path navigates to
        // sign-in and unmounts this anyway, and closing pre-emptively is what
        // made a failure silent.
        onConfirm={() => {
          setDisconnectError(null);
          disconnectMutation.mutate();
        }}
      />

    </AppShell>
  );
}

/** Hebrew counts one, two and many differently. */
function childrenPhrase(count: number): string {
  if (count === 0) return 'הילדים';
  if (count === 1) return 'הילד';
  if (count === 2) return '2 הילדים';
  return `${count} הילדים`;
}

/**
 * Which schools survive the unlink, named.
 *
 * Naming them is the point: "the other school's data stays" is abstract, while
 * "הנתונים של אורט רמון יישארו" is something a parent can check against what
 * they meant to do.
 */
function remainingSchoolsPhrase(links: SchoolLink[], removing: SchoolLink): string {
  const remaining = links.filter((link) => link.id !== removing.id);
  if (remaining.length === 0) return '';
  const names = remaining.map((link) => `"${link.schoolName}"`).join(' ו');
  return ` הנתונים של ${names} יישארו.`;
}

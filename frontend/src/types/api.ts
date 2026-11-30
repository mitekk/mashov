// ─── Common ────────────────────────────────────────────────────────────────

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: PaginationMeta;
}

export interface ApiError {
  error: {
    code: string;
    message: string;
    details?: Array<{ field: string; message: string }>;
  };
}

/**
 * A downloadable file attached to a mail message, homework item or behavior
 * event. All three upstream payloads carry exactly these two fields — no MIME
 * type and no size — which is why the viewer reads the type from the download
 * response's `Content-Type` header instead.
 */
export interface Attachment {
  fileId: string;
  fileName: string;
}

// ─── Freshness ─────────────────────────────────────────────────────────────

export type FreshnessState = 'fresh' | 'syncing' | 'stale' | 'degraded';

export interface FreshnessStatus {
  state: FreshnessState;
  lastSyncAt: string | null;
  staleSources: string[];
}

// ─── Dashboard ─────────────────────────────────────────────────────────────

export interface DashboardSummary {
  newConversations: number;
  recentHomeworkCount: number;
  recentBehaviorCount: number;
  childrenCount: number;
}

export type FeedSourceType = 'homework' | 'behavior' | 'mail' | 'positive';
export type FeedPriority = 'high' | 'medium' | 'low';

export interface FeedItem {
  id: string;
  sourceType: FeedSourceType;
  sourceId: string;
  studentGuid: string | null;
  studentName: string | null;
  /** `null` for mail (household-wide) and for an unstamped child. */
  schoolId: string | null;
  schoolShortLabel: string | null;
  title: string;
  summary: string;
  category: string;
  priority: FeedPriority;
  isPositive: boolean;
  isNew: boolean;
  isArchived: boolean;
  hasAttachments: boolean;
  eventAt: string;
  syncedAt: string;
  linkPath: string;
}

export interface DashboardChildCard {
  studentGuid: string;
  privateName: string;
  familyName: string;
  fullName: string;
  classCode: string;
  classNum: number;
  /** Unread this school year, not a rolling window (ADR-0034). */
  recentHomeworkCount: number;
  /** Unread `attention` events this school year. */
  recentBehaviorCount: number;
  positiveBehaviorCount: number;
  /** Attendance and anything unmapped: shown, but not as negative. */
  neutralBehaviorCount: number;
  latestUpdateAt: string | null;
  oneLineStatus: string;
  /** `null` for a child with no ownership stamp: the UI shows no badge. */
  schoolId: string | null;
  schoolShortLabel: string | null;
}

export interface DashboardResponse {
  freshness: FreshnessStatus;
  summary: DashboardSummary;
  feed: FeedItem[];
  children: DashboardChildCard[];
}

// ─── Feed ──────────────────────────────────────────────────────────────────

export type FeedResponse = PaginatedResponse<FeedItem>;

// ─── Children ──────────────────────────────────────────────────────────────

export interface ChildListItem {
  studentGuid: string;
  privateName: string;
  familyName: string;
  fullName: string;
  classCode: string;
  classNum: number;
  gender: string;
  isActive: boolean;
  /** Unread this school year, not a rolling window (ADR-0034). */
  recentHomeworkCount: number;
  /** Unread `attention` events this school year. */
  recentBehaviorCount: number;
  positiveBehaviorCount: number;
  /** Attendance and anything unmapped: shown, but not as negative. */
  neutralBehaviorCount: number;
  subjectCount: number;
  latestUpdateAt: string | null;
  /** `null` for a child with no ownership stamp: the UI shows no badge. */
  schoolId: string | null;
  schoolName: string | null;
  schoolShortLabel: string | null;
  semel: number | null;
}

export interface ChildrenResponse {
  data: ChildListItem[];
}

export interface ChildStudent {
  studentGuid: string;
  privateName: string;
  familyName: string;
  fullName: string;
  classCode: string;
  classNum: number;
  gender: string;
  isActive: boolean;
}

export interface ChildSummary {
  /** Unread this school year, not a rolling window (ADR-0034). */
  recentHomeworkCount: number;
  /** Unread `attention` events this school year. */
  recentBehaviorCount: number;
  positiveBehaviorCount: number;
  /** Attendance and anything unmapped: shown, but not as negative. */
  neutralBehaviorCount: number;
  subjectCount: number;
  totalWeeklyHours: number;
}

export interface ChildWorkspaceResponse {
  student: ChildStudent;
  summary: ChildSummary;
  lastSyncAt: string | null;
}

export interface StudentRelease {
  id: number;
  studentGuid: string;
  contactGuid: string;
  releaseDate: string;
  startHour: string;
  remark: string;
  status: number;
  isDeleted: boolean;
  requestEditTime: string;
}

export interface StudentReleasesResponse {
  data: StudentRelease[];
}

export interface UpdateStudentReleaseBody extends StudentRelease {
  releaseDateMoment: string;
  isExpired: boolean;
  isDirty_menu: boolean;
}

export interface CreateStudentReleaseBody {
  releaseDate: string;
  remark: string;
  studentGuid: string;
  startHour: string;
}

export interface SchoolActivity {
  id: number;
  createTime: string;
  activityStartDate: string;
  activityEndDate: string;
  activityType: number;
  creatorGuid: string;
  title: string;
  description: string;
  endAnswerDate: string;
  isAnswered: boolean;
}

// ─── Homework ──────────────────────────────────────────────────────────────

export type HomeworkFile = Attachment;

export interface HomeworkItem {
  id: string;
  studentGuid: string;
  lessonId: number;
  groupId: number;
  lessonDate: string;
  lesson: number;
  subjectName: string;
  homeworkText: string;
  remark: string | null;
  files: HomeworkFile[];
  isNew: boolean;
  isArchived: boolean;
  /**
   * The item belongs to a school year the student has already left, which the
   * API derives rather than stores. Such an item is always archived and can
   * never be restored, so the UI shows a `שנה קודמת` badge where the archive
   * toggle would be (ADR-0036).
   */
  isPastYear: boolean;
  updatedAt: string;
}

export type HomeworkResponse = PaginatedResponse<HomeworkItem>;
export type HomeworkDetailResponse = HomeworkItem;

// ─── Behavior ──────────────────────────────────────────────────────────────

export type BehaviorBucket = 'attention' | 'positive' | 'neutral';

export type BehaviorFile = Attachment;

export interface BehaviorItem {
  id: string;
  studentGuid: string;
  lessonId: number;
  groupId: number;
  eventCode: number;
  achvaCode: number;
  achvaName: string;
  bucket: BehaviorBucket;
  priority: FeedPriority;
  justifiable: boolean;
  lessonDate: string;
  lesson: number | null;
  subject: string;
  reporter: string;
  remark: string | null;
  justification: string | null;
  files: BehaviorFile[];
  eventAt: string;
  isNew: boolean;
  isArchived: boolean;
  /** See `HomeworkItem.isPastYear`. */
  isPastYear: boolean;
  updatedAt: string;
}

export type BehaviorResponse = PaginatedResponse<BehaviorItem>;
export type BehaviorDetailResponse = BehaviorItem;

// ─── Subjects ──────────────────────────────────────────────────────────────

export interface TeacherInfo {
  teacherGuid: string;
  teacherName: string;
}

export interface SubjectEnrollment {
  id: string;
  studentGuid: string;
  groupId: number;
  groupName: string;
  subjectName: string;
  teachers: TeacherInfo[];
  inactiveTeachers: TeacherInfo[];
  weeklyHours: number;
  lessonsCount: number;
  updatedAt: string;
}

/**
 * Which school year a per-child section was read at, and which years that
 * child actually holds rows for.
 *
 * Lets an empty section say WHY it is empty: a child whose school has not
 * published this year's data yet renders identically to a child who genuinely
 * has none, and the two want different words. Optional throughout, because a
 * backend that predates it simply omits it.
 */
export interface SectionYearMeta {
  schoolYear: number;
  yearsAvailable: number[];
}

export interface SubjectsResponse {
  data: SubjectEnrollment[];
  meta?: SectionYearMeta;
}

// ─── Grades ────────────────────────────────────────────────────────────────

/**
 * `gradeTypeId` is a plain `number` on purpose: a code we have not seen must
 * render rather than fail to parse. The codes observed upstream are
 * 1 = מבחן, 2 = בוחן, 3 = הערכה חלופית (עבודה עצמאית),
 * 4 = הערכה חלופית (עבודת צוות), 7 = מטלה עם ציון.
 */
export interface GradeItem {
  id: string;
  studentGuid: string;
  gradingEventId: number;
  grade: number;
  gradingPeriod: number;
  gradeTypeId: number;
  gradeType: string;
  gradingEvent: string;
  groupId: number;
  groupName: string;
  subjectName: string;
  teacherName: string;
  eventDate: string;
  enteredAt: string;
  updatedAt: string;
}

export interface GradesResponse {
  data: GradeItem[];
}

// ─── Notices ───────────────────────────────────────────────────────────────

export interface NoticeItem {
  id: string;
  studentGuid: string;
  eventId: number;
  eventText: string;
  expirationDate: string;
  inSite: boolean;
  updatedAt: string;
}

export interface NoticesResponse {
  data: NoticeItem[];
}

// ─── Mail ──────────────────────────────────────────────────────────────────

export interface RecentConversation {
  conversationId: string;
  subject: string;
  senderNamePreview: string;
  sendTime: string;
  isNew: boolean;
  hasAttachments: boolean;
  preventReply: boolean;
}

export interface MailSummary {
  newConversations: number;
  recentConversations: RecentConversation[];
  lastSyncAt: string | null;
}

export interface ConversationListItem {
  conversationId: string;
  subject: string;
  senderNamePreview: string;
  sendTime: string;
  isNew: boolean;
  hasAttachments: boolean;
  preventReply: boolean;
  labels: string[];
  lastFetchedAt: string;
  /** `null` on an unstamped conversation: the UI shows no badge. */
  schoolId: string | null;
  schoolShortLabel: string | null;
}

export type ConversationsResponse = PaginatedResponse<ConversationListItem>;

export interface MessageRecipient {
  displayOrder: number;
  displayName: string;
  valueType: string;
  targetType: string;
  isGroup: boolean;
}

export type ConversationAttachment = Attachment;

export interface ConversationMessage {
  messageId: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  subject: string;
  bodyHtmlSanitized: string;
  bodyTextPreview: string;
  sendTime: string;
  isNew: boolean;
  recipients: MessageRecipient[];
  files: ConversationAttachment[];
  hasAttachments: boolean;
  preventReply: boolean;
  sentViaEmail: boolean;
  sentViaSms: boolean;
}

export interface ConversationDetail {
  conversationId: string;
  subject: string;
  sendTime: string;
  isNew: boolean;
  hasDrafts: boolean;
  hasAttachments: boolean;
  preventReply: boolean;
  labels: string[];
  messages: ConversationMessage[];
  lastFetchedAt: string;
}

// ─── Settings ──────────────────────────────────────────────────────────────

export type SourceStatus = 'fresh' | 'stale' | 'failed' | 'never_synced';

export interface SourceHealth {
  source: string;
  status: SourceStatus;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastErrorMessage: string | null;
  fetchedCount: number | null;
  staleThresholdMinutes: number;
}

/**
 * The age of the *content*, not of the last sync. `stale_year` is the state
 * that catches a dead school year — every source can read `fresh` while the
 * newest homework in the database is from a school year that has ended.
 */
export type ContentFreshnessStatus = 'current' | 'stale_year' | 'no_content';

export interface ContentFreshness {
  expectedSchoolYear: number;
  observedSchoolYear: number;
  newestContentAt: string | null;
  contentAgeDays: number | null;
  status: ContentFreshnessStatus;
}

export interface SourceHealthResponse {
  sources: SourceHealth[];
  overallState: FreshnessState;
  lastFullSyncAt: string | null;
  contentFreshness: ContentFreshness | null;
}

/** One child of one school, as the parent-details card lists them. */
export interface ProfileChild {
  studentGuid: string;
  fullName: string;
  classCode: string;
  classNum: number;
}

export interface ParentProfile {
  /// Which linked school these details were read from. `upstreamUserId` is a
  /// per-school id, so a two-school household has one entry per school and
  /// the caption must say which one.
  householdConnectionId: string;
  upstreamUserId: string;
  displayName: string;
  email: string;
  cellphone: string;
  schoolName: string;
  schoolYear: number;
  schoolCode: number;
  detailsState: number;
  /**
   * The children THIS school lists, from the visibility edge rather than from
   * the name string.
   *
   * `displayName` used to carry one of them in brackets -- the creating
   * credential's -- which is how both of a two-school parent's cards came to
   * name the same child. `[]` while a school's first roster sync is pending.
   */
  children: ProfileChild[];
  updatedAt: string;
}

// ─── IsNew / Archive mutations ─────────────────────────────────────────────

export interface MarkIsNewRequest { isNew: boolean }
export interface MarkArchivedRequest { isArchived: boolean }

// ─── Bulk Child Actions ────────────────────────────────────────────────────

export interface BulkUpdateResponse {
  updated: number;
}

export interface HomeworkBulkIsNewRequest {
  homeworkIds: string[];
  isNew: boolean;
}

export interface HomeworkBulkArchiveRequest {
  homeworkIds: string[];
  isArchived: boolean;
}

export interface BehaviorBulkIsNewRequest {
  behaviorIds: string[];
  isNew: boolean;
}

export interface BehaviorBulkArchiveRequest {
  behaviorIds: string[];
  isArchived: boolean;
}

// ─── Sync ──────────────────────────────────────────────────────────────────

export type SyncTaskStatus = 'success' | 'failed';
/**
 * `failed` is a school whose refresh threw: `POST /sync/refresh` runs one per
 * connection and aggregates worst-wins, so a school that never returned has no
 * `partial` to report.
 */
export type SyncRefreshStatus = 'success' | 'partial' | 'failed';

export interface SyncTaskSummary {
  fetchedCount: number;
  createdCount: number;
  updatedCount: number;
  failedCount: number;
}

export interface SyncTaskResult {
  task: string;
  status: SyncTaskStatus;
  summary: SyncTaskSummary;
  errorMessages: string[];
  startedAt: string;
  endedAt: string;
  durationMs: number;
}

/** One school's own outcome, so a two-school household is not one number. */
export interface SyncRefreshSchool {
  schoolId: string;
  semel: number;
  schoolName: string | null;
  status: SyncRefreshStatus;
}

export interface SyncRefreshResponse {
  /**
   * Worst-wins across every school in the household, and `tasks` is the
   * concatenation of theirs. Both described the first connection alone until
   * the envelope was aggregated.
   */
  status: SyncRefreshStatus;
  /** Earliest start and latest end across the schools: the span the parent waited. */
  startedAt: string;
  endedAt: string;
  durationMs: number;
  /**
   * One entry per task **per school**, concatenated — so `task` is not unique.
   * A two-school household carries two `homework` entries, and both
   * `tasks.find((t) => t.task === …)` and `key={task.task}` would silently keep
   * one school and drop the other. Group by school instead.
   */
  tasks: SyncTaskResult[];
  /** One entry per refreshed connection. Additive; no caller reads it yet. */
  schools: SyncRefreshSchool[];
}

// ─── Timetable ─────────────────────────────────────────────────────────────

export interface TimetableEntry {
  id: string;
  studentGuid: string;
  groupId: number;
  day: number;
  lesson: number;
  roomNum: string;
  weeks: number;
  groupName: string;
  subjectName: string;
  teachers: TeacherInfo[];
  updatedAt: string;
}

/** One lesson period's clock window, both ends as "HH:MM". */
export interface BellPeriod {
  lesson: number;
  startTime: string;
  endTime: string;
}

/**
 * A gap between two periods. Derived server-side from the bell schedule, not
 * fetched: the upstream serves period rows only (ADR-0037).
 */
export interface BellBreak {
  afterLesson: number;
  startTime: string;
  endTime: string;
  minutes: number;
  kind: 'recess' | 'lunch';
}

/**
 * The school day's clock, and where it came from.
 *
 * `source: 'default'` means these are the bundled approximate times, not the
 * school's own — anything that renders them has to say so.
 */
export interface TimetableSchedule {
  source: 'school' | 'default';
  periods: BellPeriod[];
  breaks: BellBreak[];
}

/**
 * `schedule` is optional on purpose: a backend older than the bell schedule
 * answers without it, and the grid still has to render.
 */
export type TimetableResponse = {
  data: TimetableEntry[];
  schedule?: TimetableSchedule;
  meta?: SectionYearMeta;
};

// ─── Lesson Plans ───────────────────────────────────────────────────────────

export interface LessonPlan {
  groupid: number;
  lessondate: string;
  lesson: number;
  plan: string;
  lessonLink?: string;
}

export type LessonPlansResponse = { data: LessonPlan[] };

// ─── Lesson History ─────────────────────────────────────────────────────────

export interface LessonHistoryLog {
  lessonID: number;
  groupId: number;
  lessonDate: string;
  lesson: number;
  tookPlace: boolean;
  remark: string;
  homeWork?: string;
  lessontype: number;
  reporterid: number;
  reporterGuid: string;
}

export interface LessonHistoryEntry {
  groupName: string;
  subjectName: string;
  lessonLog: LessonHistoryLog;
}

export type LessonHistoryResponse = { data: LessonHistoryEntry[] };

// ─── Bulk Mail Actions ─────────────────────────────────────────────────────

export interface MailBulkActionRequest {
  conversationIds: string[];
}

export interface MailBulkActionResponse {
  updated: number;
}

// ─── Auth / User ───────────────────────────────────────────────────────────

/** The slice of a school link every page's badge needs. */
export interface MeSchool {
  id: string;
  semel: number;
  schoolName: string;
  /** Short enough for a chip on a 360px row; resolved server-side. */
  shortLabel: string;
  schoolYear: number;
  /**
   * The stored Mashov password no longer works -- today, because a password
   * reset through the in-app recovery flow succeeded.
   *
   * Per school on purpose: reset school B, sign in with school A's password,
   * and the app has a perfectly valid session while B's background sync is
   * dead. Cleared by any sign-in for that school, and by re-entering the
   * password here.
   */
  credentialStale: boolean;
}

export interface AppUser {
  mashovUserId: string;
  username: string;
  /** The parent's own name; the credential's `[child class]` tag is stripped. */
  displayName: string;
  /**
   * How many children the household has, over the same predicate
   * `GET /children` uses -- so the header and that page cannot disagree.
   */
  childrenCount: number;
  /**
   * Every connected school, newest sign-in first; `[]` when none.
   *
   * Every new school-aware surface gates on `schools.length >= 2`, so with one
   * school the DOM is byte-identical to before this field existed.
   */
  schools: MeSchool[];
}

/** One connected Mashov account, as the management screen needs it. */
export interface SchoolLink {
  id: string;
  semel: number;
  schoolName: string;
  shortLabel: string;
  schoolYear: number;
  /** Shown so a parent with two accounts can tell them apart. Never a password. */
  username: string;
  childrenCount: number;
  isPrimary: boolean;
  lastLoginAt: string | null;
  /** `null` means the first sync has not finished yet. */
  lastSyncAt: string | null;
  active: boolean;
  /**
   * The stored Mashov password no longer works -- today, because a password
   * reset through the in-app recovery flow succeeded.
   *
   * Per school on purpose: reset school B, sign in with school A's password,
   * and the app has a perfectly valid session while B's background sync is
   * dead. Cleared by any sign-in for that school, and by re-entering the
   * password here.
   */
  credentialStale: boolean;
}

export type SchoolLinksResponse = PaginatedResponse<SchoolLink>;

export interface School {
  semel: number;
  name: string;
  years: number[];
}

export interface LoginRequest {
  semel: number;
  username: string;
  password: string;
}

/**
 * Error codes `POST /auth/login` can answer with, derived from Mashov's
 * `Reason` response header.
 *
 * Only `INVALID_CREDENTIALS` is a 401; everything else is 400, 422, 429 or
 * 502. That is deliberate and load-bearing — `apiFetch` hard-redirects to
 * `/auth/sign-in` on any 401 whose code is not `INVALID_CREDENTIALS`, so a
 * signposted failure answered 401 would bounce the parent off the page
 * carrying the instructions they need.
 */
export type AuthErrorCode =
  | 'INVALID_CREDENTIALS'
  /** Mashov opened an MFA challenge; `error.challengeId` is the handle on it. */
  | 'MFA_REQUIRED'
  | 'PASSWORD_CHANGE_REQUIRED'
  | 'CREDENTIALS_SETUP_REQUIRED'
  /** Mashov escalated to a Cloudflare Turnstile challenge. */
  | 'CAPTCHA_REQUIRED'
  | 'NO_CHILDREN'
  | 'SCHOOL_CLOSED'
  | 'USER_INACTIVE'
  | 'USE_USERNAME'
  | 'UPSTREAM_ERROR'
  // Password recovery.
  | 'RECOVERY_THROTTLED'
  | 'RECOVERY_SESSION_EXPIRED'
  | 'INVALID_RECOVERY_CODE'
  | 'RECOVERY_CODE_EXPIRED'
  | 'RECOVERY_LOCKED'
  | 'SECOND_CODE_REQUIRED'
  | 'WEAK_PASSWORD'
  // MFA.
  | 'INVALID_MFA_CODE'
  | 'MFA_CODE_EXPIRED'
  | 'MFA_LOCKED'
  | 'MFA_RESEND_TOO_SOON'
  | 'MFA_CONTACT_MISSING'
  | 'MFA_SEND_REFUSED'
  // Forced credential change.
  | 'USERNAME_TAKEN'
  | 'USERNAME_LOCKED'
  | 'CREDENTIALS_SETUP_FAILED'
  // Passwordless sign-in.
  // Shared.
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED';

/** The envelope every backend error uses; see `.claude/rules/api.md`. */
export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Array<{ field: string; message: string }>;
    /** Only on `MFA_REQUIRED`. Beside the three standard fields, not in `details`. */
    challengeId?: string;
  };
}

export interface LoginResponse {
  ok: boolean;
  isFirstLogin: boolean;
}

// ─── Sync Status ───────────────────────────────────────────────────────────

/**
 * `idle` — no refresh in flight. `stale` — a running refresh stopped reporting,
 * so whoever owned it is gone. `unknown` — the backend could not read the
 * progress store; the client keeps polling rather than treating it as failure.
 */
export type SyncStatusPhase =
  | 'idle'
  | 'running'
  | 'stale'
  | 'success'
  | 'partial'
  | 'failed'
  | 'unknown';

export interface SyncTaskProgress {
  /** The camelCase name `SyncService.buildTasks` uses. */
  task: string;
  status: 'running' | 'success' | 'failed';
  /**
   * The `sync_run.source` base name this task writes, which is how `/more`
   * keys its rows. Mapped on the backend (`sync.controller.ts`) from the
   * camelCase `task` via `policyForTask`, because the two naming conventions
   * are different strings for the same thing. Optional: an older backend
   * does not send it.
   */
  source?: string;
}

export interface SyncStatus {
  done: boolean;
  /** Legacy alias for `tasksSettled`, kept for older payloads. */
  sourcesCompleted: number;
  /** Legacy alias for `tasksTotal`, kept for older payloads. */
  sourcesTotal: number;
  // Everything below is optional on purpose: a payload from before the refresh
  // envelope landed is still a valid SyncStatus.
  phase?: SyncStatusPhase;
  refreshId?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  tasksTotal?: number;
  tasksSettled?: number;
  tasksFailed?: number;
  currentTask?: string | null;
  tasks?: SyncTaskProgress[];
}

/**
 * `GET /api/v1/sync/data-version` — what the client revalidates its cache
 * against.
 *
 * `sources` is an OPEN record, not `Record<DataSourceName, …>`: the payload is
 * external, a newer backend may report a source this client has no mapping
 * for, and `data-version-map.ts` already ignores one. A closed union would be
 * a lie the client has already handled.
 */
export interface DataVersion {
  /** ISO-8601 UTC per base source name. A source that never synced is absent. */
  sources: Record<string, string | null>;
  /** `v1-<16 hex>`, or the `v1-unavailable` sentinel when the read failed. */
  version: string;
  /** A keep-polling hint. `GET /sync/status` is the authority on progress. */
  refreshing: boolean;
  /** 0 means no linked school, which is not an error. */
  connectionCount: number;
}

// --- Telegram updates -------------------------------------------------------
//
// A parent connects their own Telegram in `/more` rather than an operator
// inserting a chat id by hand. See ADR-0033.

/** One child's subscription to a delivery channel. */
export interface DigestRecipient {
  id: string;
  userId: string;
  studentGuid: string;
  /** 'telegram' today; the backend's DigestSender interface allows more. */
  channel: string;
  /** Telegram chat id. */
  address: string;
  displayName: string | null;
  enabled: boolean;
  activeFrom: string;
  createdAt: string;
  updatedAt: string;
}

export interface DigestRecipientsResponse {
  data: DigestRecipient[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface DigestRecipientResponse {
  data: DigestRecipient;
}

/** A freshly minted one-time link, and where to send the parent with it. */
export interface TelegramLink {
  code: string;
  deepLink: string;
  botUsername: string;
  expiresAt: string;
}

export interface TelegramLinkResponse {
  data: TelegramLink;
}

export type TelegramLinkStatus = 'pending' | 'linked' | 'expired';

export interface TelegramLinkState {
  status: TelegramLinkStatus;
  linkedAt: string | null;
  recipientCount: number;
  /** The confirmation message the backend sends the instant the chat is bound. */
  confirmationSent: boolean;
  /**
   * Bound, but the confirmation has neither landed nor failed yet. The backend
   * marks the code consumed before it has tried to send, so this is the state
   * to wait in rather than resolve pessimistically.
   */
  confirmationPending: boolean;
  confirmationError: string | null;
  /**
   * The children the server actually subscribed, which is not always what the
   * parent ticked: one whose roster links moved between minting and START is
   * skipped. The last step names these.
   */
  subscribedGuids: string[];
  /**
   * Whether this server will actually send briefings from here on --
   * DIGEST_ENABLED and not DIGEST_DRY_RUN. The last step says so plainly rather
   * than promising messages that will never arrive.
   */
  deliveryEnabled: boolean;
}

export interface TelegramLinkStateResponse {
  data: TelegramLinkState;
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

/**
 * The subjects `POST /feedback` accepts.
 *
 * Duplicated from `FEEDBACK_SUBJECTS` in
 * `backend/src/feedback/feedback.service.ts` -- separate tsconfig roots, no
 * shared package, the same lane as `lib/school-link-errors.ts`. Declared as a
 * union rather than an array so the Hebrew label map can be typed
 * `Record<FeedbackSubject, string>`: a subject added on one side without a
 * label fails `tsc` instead of rendering blank.
 */
export type FeedbackSubject =
  | 'bug'
  | 'suggestion'
  | 'data'
  | 'account'
  | 'notifications'
  | 'timetable'
  | 'other';

export interface CreateFeedbackBody {
  subject: FeedbackSubject;
  /** Required only when `subject` is `'other'`; max 80 characters. */
  subjectOther?: string;
  contactEmail?: string;
  content: string;
  /**
   * Path only -- never the query or hash. The path itself does carry a child
   * guid on `/children/<guid>`, which is the point: it says which child the
   * report is about.
   */
  pagePath?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  appVersion?: string;
}

/** What the server confirms. Nothing the parent wrote is echoed back. */
export interface FeedbackReceipt {
  id: string;
  subject: string;
  createdAt: string;
}

export interface FeedbackResponse {
  data: FeedbackReceipt;
}

// ---------------------------------------------------------------------------
// Admin feedback triage (operator-only; ADR-0045)
// ---------------------------------------------------------------------------

/**
 * The three triage lenses, mirroring `ADMIN_FEEDBACK_FILTERS` in
 * `backend/src/admin-feedback/admin-feedback.service.ts`.
 *
 *  - `new`      -> nobody has opened it yet (`readAt` is null)
 *  - `awaiting` -> there is a reply address and no reply has been recorded
 */
export type AdminFeedbackFilter = 'all' | 'new' | 'awaiting';

/**
 * One row of the triage list. No `content`: the detail view carries it, and a
 * list of fifty reports should not ship fifty 2000-character bodies.
 */
export interface AdminFeedbackListItem {
  id: string;
  subject: FeedbackSubject | string;
  subjectOther: string | null;
  displayName: string;
  username: string;
  /** Whether this report can be answered at all -- what `awaiting` filters on. */
  hasContactEmail: boolean;
  /** Pre-rendered `label (semel)`, from the row's own snapshot. */
  schools: string[];
  createdAt: string;
  /** Delivery state. Null means the outbox has not sent it yet. */
  notifiedAt: string | null;
  readAt: string | null;
  respondedAt: string | null;
}

export interface AdminFeedbackDetail extends AdminFeedbackListItem {
  contactEmail: string | null;
  content: string;
  pagePath: string | null;
  userAgent: string | null;
  viewportWidth: number | null;
  viewportHeight: number | null;
  appVersion: string | null;
  mashovUserId: string;
  notifyAttempts: number;
  /** The last delivery failure, bot token already redacted by the sender. */
  notifyError: string | null;
}

export interface AdminFeedbackListResponse {
  data: AdminFeedbackListItem[];
  pagination: PaginationMeta;
}

export interface AdminFeedbackDetailResponse {
  data: AdminFeedbackDetail;
}

// ─── In-app Mashov auth: recovery, MFA ─────────────────────────────────────

/** Which channel Mashov should send the one-time code on. */
export type RecoveryChannel = 'email' | 'sms';

export interface StartRecoveryRequest {
  semel: number;
  /** The national ID number. Also the Mashov username, for most accounts. */
  idNumber: string;
  channel: RecoveryChannel;
  /**
   * The email address or mobile number the code is sent to.
   *
   * Mashov takes the destination from the parent and checks it against what
   * the school holds -- it does NOT send to a contact it already has, which is
   * how the OTP and MFA flows work but not this one. A destination the school
   * does not hold is refused, and that refusal is folded into the same 202 as
   * an unknown ID.
   */
  destination: string;
}

/**
 * Always a 202, for a real account and an unknown one alike — the body is
 * byte-identical either way, so this response says nothing about whether the
 * ID number exists. The copy on screen has to be enumeration-safe too: "if the
 * details are correct, a code was sent", never "a code was sent".
 */
export interface StartRecoveryResponse {
  /**
   * Opaque, single-use, server-side TTL. Safe in a URL in a way a verification
   * code is not, which is what lets a refresh of the reset form not strand the
   * parent.
   */
  recoveryId: string;
  /** Mashov sent a code to BOTH channels and wants both back. Server-decided. */
  requiresSecondChannel: boolean;
  channel: RecoveryChannel;
}

export interface CompleteRecoveryRequest {
  code: string;
  /** Only when `requiresSecondChannel` was true. */
  secondCode?: string;
  newPassword: string;
}

export interface CompleteRecoveryResponse {
  ok: true;
  /** A parent who forgot their password often forgot the username too. */
  username: string | null;
}

export interface SendMfaCodeRequest {
  method: RecoveryChannel;
}

export interface CreateMfaSessionRequest {
  semel: number;
  username: string;
  /**
   * Required. Mashov's own verify route rejects a password and our backend
   * strips it before calling upstream — but the sync crons re-login by
   * decrypting a stored credential, so an MFA sign-in with no password would
   * give a working session and no background sync at all.
   */
  password: string;
  code: string;
}

export interface CreateMfaSessionResponse {
  ok: true;
  isFirstLogin: boolean;
}

// ─── In-app Mashov auth: MFA, recovery, forced credential change ───────────

export interface SetCredentialsRequest {
  semel: number;
  username: string;
  /** The CURRENT password. Mashov proves it before changing anything. */
  password: string;
  newPassword?: string;
  newUsername?: string;
  /** From the 403 that demanded the change. */
  challengeId?: string;
}

export interface SetCredentialsResponse {
  ok: true;
  isFirstLogin: boolean;
}







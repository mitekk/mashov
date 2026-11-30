import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FeedItem } from '@/types/api';
import {
  archiveBehaviorMany,
  archiveHomeworkMany,
  markBehaviorManyIsNew,
  markHomeworkManyIsNew,
} from '@/api/children';
import {
  archiveConversations,
  markConversationsRead,
  markConversationsUnread,
  unarchiveConversations,
} from '@/api/mail';
import { invalidateFeedItemState } from '@/lib/query-invalidation';

interface FeedBulkIsNewInput {
  items: FeedItem[];
  isNew: boolean;
}

interface FeedBulkArchiveInput {
  items: FeedItem[];
  isArchived: boolean;
}

function hasStudentGuid(item: FeedItem): item is FeedItem & { studentGuid: string } {
  return typeof item.studentGuid === 'string' && item.studentGuid.trim().length > 0;
}

function groupByStudentGuid(items: FeedItem[]): Map<string, FeedItem[]> {
  const grouped = new Map<string, FeedItem[]>();

  items.forEach((item) => {
    if (!hasStudentGuid(item)) return;
    const group = grouped.get(item.studentGuid) ?? [];
    group.push(item);
    grouped.set(item.studentGuid, group);
  });

  return grouped;
}

function uniqueIds(items: FeedItem[], source: 'id' | 'sourceId' = 'id'): string[] {
  return [...new Set(items.map((item) => item[source]).filter((value) => value.length > 0))];
}

export function useFeedBulkActions() {
  const queryClient = useQueryClient();

  // A shared helper derived from the source map, not a sixth hand-written copy
  // of this list: the copy this replaces had already drifted, omitting
  // ['children'] so the counts a bulk action had just changed stayed on screen.
  //
  // The narrow helper, though, not the post-sync one. A bulk action rewrites
  // per-item state on homework, behaviour and mail rows only -- it is not a
  // sync, and nothing it does can move a grade, a notice or the timetable.
  const invalidateTouched = () => {
    void invalidateFeedItemState(queryClient);
  };

  const markIsNew = useMutation({
    mutationFn: async ({ items, isNew }: FeedBulkIsNewInput) => {
      if (items.length === 0) return;

      const activeItems = items.filter((item) => !item.isArchived);
      const homeworkItems = activeItems.filter((item) => item.sourceType === 'homework');
      const behaviorItems = activeItems.filter(
        (item) => item.sourceType === 'behavior' || item.sourceType === 'positive',
      );
      const mailItems = activeItems.filter((item) => item.sourceType === 'mail');

      const homeworkGroups = groupByStudentGuid(homeworkItems);
      const behaviorGroups = groupByStudentGuid(behaviorItems);
      const tasks: Array<Promise<unknown>> = [];

      homeworkGroups.forEach((groupItems, studentGuid) => {
        const homeworkIds = uniqueIds(groupItems, 'id');
        if (homeworkIds.length === 0) return;
        tasks.push(markHomeworkManyIsNew(studentGuid, homeworkIds, isNew));
      });

      behaviorGroups.forEach((groupItems, studentGuid) => {
        const behaviorIds = uniqueIds(groupItems, 'id');
        if (behaviorIds.length === 0) return;
        tasks.push(markBehaviorManyIsNew(studentGuid, behaviorIds, isNew));
      });

      const conversationIds = uniqueIds(mailItems, 'sourceId');
      if (conversationIds.length > 0) {
        tasks.push(isNew
          ? markConversationsUnread(conversationIds)
          : markConversationsRead(conversationIds));
      }

      await Promise.all(tasks);
    },
    onSuccess: invalidateTouched,
  });

  const archive = useMutation({
    mutationFn: async ({ items, isArchived }: FeedBulkArchiveInput) => {
      if (items.length === 0) return;

      const homeworkItems = items.filter((item) => item.sourceType === 'homework');
      const behaviorItems = items.filter(
        (item) => item.sourceType === 'behavior' || item.sourceType === 'positive',
      );
      const mailItems = items.filter((item) => item.sourceType === 'mail');

      const homeworkGroups = groupByStudentGuid(homeworkItems);
      const behaviorGroups = groupByStudentGuid(behaviorItems);
      const tasks: Array<Promise<unknown>> = [];

      homeworkGroups.forEach((groupItems, studentGuid) => {
        const homeworkIds = uniqueIds(groupItems, 'id');
        if (homeworkIds.length === 0) return;
        tasks.push(archiveHomeworkMany(studentGuid, homeworkIds, isArchived));
      });

      behaviorGroups.forEach((groupItems, studentGuid) => {
        const behaviorIds = uniqueIds(groupItems, 'id');
        if (behaviorIds.length === 0) return;
        tasks.push(archiveBehaviorMany(studentGuid, behaviorIds, isArchived));
      });

      const conversationIds = uniqueIds(mailItems, 'sourceId');
      if (conversationIds.length > 0) {
        tasks.push(isArchived
          ? archiveConversations(conversationIds)
          : unarchiveConversations(conversationIds));
      }

      await Promise.all(tasks);
    },
    onSuccess: invalidateTouched,
  });

  return { markIsNew, archive };
}

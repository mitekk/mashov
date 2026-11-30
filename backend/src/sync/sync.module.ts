import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { MashovSessionModule } from '../session/mashov-session.module';
import { SchoolYearModule } from '../common/school-year/school-year.module';
import { RedisModule } from '../redis/redis.module';
import { SyncRunService } from './sync-run.service';
import { BehaviorClassifierService } from './behavior-classifier.service';
import { FreshnessService } from './freshness.service';
import { SyncRunRetentionService } from './sync-run-retention.service';
import { RosterPresenceService } from './roster-presence.service';
import { RefreshProgressService } from './refresh-progress.service';
import { DataVersionService } from './data-version.service';
import { SyncService } from './sync.service';
import { SyncOnReadService } from './sync-on-read.service';
import { SyncController } from './sync.controller';
import { MailCountsTask } from './tasks/mail-counts.task';
import { MailInboxTask } from './tasks/mail-inbox.task';
import { HomeworkTask } from './tasks/homework.task';
import { BehaviorTask } from './tasks/behavior.task';
import { GradesTask } from './tasks/grades.task';
import { AchvasTask } from './tasks/achvas.task';
import { GroupsTask } from './tasks/groups.task';
import { LessonsCountTask } from './tasks/lessons-count.task';
import { MessageBoardTask } from './tasks/message-board.task';
import { UserDetailsTask } from './tasks/user-details.task';
import { DailyBehaveTask } from './tasks/daily-behave.task';
import { OutBehaveTask } from './tasks/out-behave.task';
import { ReleasesTask } from './tasks/releases.task';
import { SchoolActivitiesTask } from './tasks/school-activities.task';
import { TimetableTask } from './tasks/timetable.task';
import { BellsTask } from './tasks/bells.task';
import { StudentsTask } from './tasks/students.task';
import { SchoolYearRolloverTask } from './tasks/school-year-rollover.task';
import { SyncRunRetentionTask } from './tasks/sync-run-retention.task';
import { NotificationWindowTask } from './tasks/notification-window.task';

@Module({
  // RedisModule is @Global, but importing it here keeps SyncModule standalone:
  // RefreshProgressService needs RedisService, and a test harness that imports
  // SyncModule alone should not have to know that.
  imports: [ConfigModule, PrismaModule, MashovSessionModule, SchoolYearModule, RedisModule],
  controllers: [SyncController],
  providers: [
    SyncOnReadService,
    SyncRunService,
    SyncRunRetentionService,
    RosterPresenceService,
    BehaviorClassifierService,
    FreshnessService,
    RefreshProgressService,
    DataVersionService,
    SyncService,
    MailCountsTask,
    MailInboxTask,
    HomeworkTask,
    BehaviorTask,
    GradesTask,
    AchvasTask,
    GroupsTask,
    LessonsCountTask,
    MessageBoardTask,
    UserDetailsTask,
    DailyBehaveTask,
    OutBehaveTask,
    ReleasesTask,
    SchoolActivitiesTask,
    TimetableTask,
    BellsTask,
    StudentsTask,
    SchoolYearRolloverTask,
    SyncRunRetentionTask,
    NotificationWindowTask,
  ],
  exports: [
    SyncOnReadService,
    SyncRunService,
    SyncRunRetentionService,
    RosterPresenceService,
    BehaviorClassifierService,
    FreshnessService,
    RefreshProgressService,
    SyncService,
    // The slow-moving sources whose crons are gone: `ChildrenService` and
    // `SettingsService` inject these to freshen on view. Exported because a
    // provider that is not exported fails only in the Nest DI graph -- the
    // unit specs construct these services positionally and never notice.
    TimetableTask,
    BellsTask,
    GroupsTask,
    LessonsCountTask,
    MessageBoardTask,
    UserDetailsTask,
    GradesTask,
  ],
})
export class SyncModule {}

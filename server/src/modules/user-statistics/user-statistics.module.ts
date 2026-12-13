import { ReadingAttemptEventsModule } from '../user-book-status/reading-attempt-events.module';
import { Module } from '@nestjs/common';

import { AppSettingsModule } from '../app-settings/app-settings.module';
import { UserReadingStatsTimeZoneBackfillService } from './user-reading-stats-timezone-backfill.service';
import { PlayerStatisticsController } from './player-statistics.controller';
import { PlayerStatisticsService } from './player-statistics.service';

import { UserStatisticsAggregationJob } from './user-statistics-aggregation.job';
import { UserStatisticsController } from './user-statistics.controller';
import { UserStatisticsRepository } from './user-statistics.repository';
import { UserStatisticsService } from './user-statistics.service';

@Module({
  imports: [AppSettingsModule, ReadingAttemptEventsModule],
  controllers: [UserStatisticsController, PlayerStatisticsController],
  providers: [
    UserStatisticsService,
    UserStatisticsRepository,
    UserStatisticsAggregationJob,
    UserReadingStatsTimeZoneBackfillService,
    PlayerStatisticsService,
  ],
  exports: [UserStatisticsService],
})
export class UserStatisticsModule {}

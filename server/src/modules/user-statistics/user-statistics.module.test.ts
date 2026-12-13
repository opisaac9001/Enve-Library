import 'reflect-metadata';

import { MODULE_METADATA } from '@nestjs/common/constants';

import { UserReadingStatsTimeZoneBackfillService } from './user-reading-stats-timezone-backfill.service';
import { PlayerStatisticsController } from './player-statistics.controller';
import { PlayerStatisticsService } from './player-statistics.service';
import { UserStatisticsAggregationJob } from './user-statistics-aggregation.job';
import { UserStatisticsController } from './user-statistics.controller';
import { UserStatisticsModule } from './user-statistics.module';
import { UserStatisticsRepository } from './user-statistics.repository';
import { UserStatisticsService } from './user-statistics.service';

describe('UserStatisticsModule', () => {
  it('registers controller and providers', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, UserStatisticsModule)).toEqual([UserStatisticsController, PlayerStatisticsController]);
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, UserStatisticsModule)).toEqual([
      UserStatisticsService,
      UserStatisticsRepository,
      UserStatisticsAggregationJob,
      UserReadingStatsTimeZoneBackfillService,
      PlayerStatisticsService,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, UserStatisticsModule)).toEqual([UserStatisticsService]);
  });
});

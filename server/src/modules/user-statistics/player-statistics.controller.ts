import { Controller, Get, Header, Query } from '@nestjs/common';

import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { PlayerFunnelQueryDto, PlayerStatisticsQueryDto } from './dto/player-statistics-query.dto';
import { PlayerStatisticsService } from './player-statistics.service';

@Controller('user-statistics')
export class PlayerStatisticsController {
  constructor(private readonly stats: PlayerStatisticsService) {}

  @Get('daily-reading')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  async dailyReading(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return (await this.stats.sessions(user, query)).daily;
  }

  @Get('reading-heatmap')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  async readingHeatmap(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return (await this.stats.sessions(user, query)).daily;
  }

  @Get('reading-source-distribution')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  async sourceDistribution(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return (await this.stats.sessions(user, query)).sources;
  }

  @Get('peak-hours')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  async peakHours(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return (await this.stats.sessions(user, query)).hours;
  }

  @Get('favorite-days')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  async favoriteDays(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return (await this.stats.sessions(user, query)).weekdays;
  }

  @Get('completion-timeline')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  completionTimeline(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return this.stats.completionTimeline(user, query);
  }

  @Get('progress-funnel')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  progressFunnel(@CurrentUser() user: RequestUser, @Query() query: PlayerFunnelQueryDto) {
    return this.stats.progressFunnel(user, query);
  }

  @Get('completion-latency')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  completionLatency(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return this.stats.completionLatency(user, query);
  }

  @Get('genre-reading-time')
  @Header('Cache-Control', 'private, no-store')
  @InteractiveOnly()
  genreReadingTime(@CurrentUser() user: RequestUser, @Query() query: PlayerStatisticsQueryDto) {
    return this.stats.genreReadingTime(user, query);
  }
}

import { Injectable } from '@nestjs/common';
import {
  READING_SESSION_SOURCE_BUCKETS,
  emptySourceBucketRecord,
  toReadingSessionSourceBucket,
  type ContentFilterRules,
  type UserDailyReadingStat,
  type UserFavoriteDayStat,
  type UserGenreReadingTimeItem,
  type UserPeakHourStat,
  type UserProgressFunnelComparison,
  type UserReadingSourceDistribution,
} from '@bookorbit/types';

import { StatsCache } from '../../common/cache/stats-cache';
import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { visibleIdsOrAllForPlace } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { addDateKeyDays, getDayRangeForDateKeys, splitReadingSessionByDay } from '../../common/utils/reading-daily-stats.utils';
import { resolveTimeZone, toDateKeyInTimeZone, toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';
import type { PlayerFunnelQueryDto, PlayerStatisticsQueryDto } from './dto/player-statistics-query.dto';
import { UserStatisticsRepository, type ActivitySessionRow } from './user-statistics.repository';

interface SessionCharts {
  daily: UserDailyReadingStat[];
  hours: UserPeakHourStat[];
  weekdays: UserFavoriteDayStat[];
  sources: UserReadingSourceDistribution;
}

interface PlayerWindow {
  libraryIds: number[] | null;
  filters?: ContentFilterRules;
  timeZone: string;
  first: string;
  last: string;
  start: Date;
  end: Date;
}

function emptyPeriod() {
  return { readingSeconds: 0, eventsCount: 0, byFormat: {} as Record<string, number>, bySource: emptySourceBucketRecord() };
}

function addTime(period: UserPeakHourStat | UserFavoriteDayStat, row: ActivitySessionRow, seconds: number) {
  const format = row.format?.trim().toUpperCase() || 'UNKNOWN';
  period.readingSeconds += seconds;
  period.eventsCount++;
  period.byFormat[format] = (period.byFormat[format] ?? 0) + seconds;
  period.bySource[toReadingSessionSourceBucket(row.source)] += seconds;
}

@Injectable()
export class PlayerStatisticsService {
  // The dashboard requests several charts at once. Share the scan only while it is running.
  private readonly pending = new StatsCache({ ttlMs: 0, maxEntries: 0 });

  constructor(
    private readonly repo: UserStatisticsRepository,
    private readonly libraries: LibraryScopeService,
  ) {}

  private async window(user: RequestUser, query: PlayerStatisticsQueryDto): Promise<PlayerWindow> {
    const visible = await visibleIdsOrAllForPlace(this.libraries, user, 'stats', query.libraryIds);
    const libraryIds = this.repo.resolveActivityLibraryIds(visible, query.libraryIds);
    const filters = user.isSuperuser ? undefined : user.contentFilters;
    const timeZone = resolveTimeZone(user.settings?.timezone);
    const last = toDateKeyInTimeZone(new Date(), timeZone);
    const first = addDateKeyDays(last, 1 - query.days);
    return { libraryIds, filters, timeZone, first, last, ...getDayRangeForDateKeys([first, last], timeZone)! };
  }

  async sessions(user: RequestUser, query: PlayerStatisticsQueryDto): Promise<SessionCharts> {
    const period = await this.window(user, query);
    return this.pending.get(String(user.id), JSON.stringify(period), () => this.scanSessions(user.id, period));
  }

  private async scanSessions(userId: number, { libraryIds, filters, start, end, first, last, timeZone }: PlayerWindow): Promise<SessionCharts> {
    const days = new Map<string, Required<UserDailyReadingStat>>();
    for (let day = first; day <= last; day = addDateKeyDays(day, 1)) {
      days.set(day, { day, readingSeconds: 0, progressDelta: 0, eventsCount: 0, bySource: emptySourceBucketRecord() });
    }
    const weekdays = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, ...emptyPeriod() }));
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, ...emptyPeriod() }));
    const localHour = new Intl.DateTimeFormat('en-US', { hour: '2-digit', hourCycle: 'h23', timeZone });
    const sources = emptySourceBucketRecord();
    const batch = 2000;
    let afterId = 0;
    while (true) {
      const rows = await this.repo.getActivitySessionPage(userId, libraryIds, start, end, afterId, batch, filters);
      for (const row of rows) {
        const source = toReadingSessionSourceBucket(row.source);
        for (const segment of splitReadingSessionByDay(row, timeZone)) {
          const day = days.get(segment.day);
          if (!day) continue;
          day.eventsCount++;
          day.readingSeconds += segment.readingSeconds;
          day.progressDelta += segment.progressDelta;
          day.bySource[source] += segment.readingSeconds;
          sources[source] += segment.readingSeconds;
          addTime(weekdays[new Date(day.day).getUTCDay()], row, segment.readingSeconds);
        }
        if (row.startedAt >= start && row.durationSeconds > 0) {
          addTime(hours[Number(localHour.format(row.startedAt))], row, row.durationSeconds);
        }
      }
      if (rows.length < batch) break;
      afterId = rows[rows.length - 1].id;
    }

    const slices = READING_SESSION_SOURCE_BUCKETS.filter((bucket) => sources[bucket] > 0).map((bucket) => ({
      bucket,
      readingSeconds: sources[bucket],
    }));
    const totalSeconds = slices.reduce((sum, slice) => sum + slice.readingSeconds, 0);
    return { daily: [...days.values()], hours, weekdays, sources: { totalSeconds, slices } };
  }

  async progressFunnel(user: RequestUser, query: PlayerFunnelQueryDto): Promise<UserProgressFunnelComparison> {
    const { libraryIds, filters, start, end, first, timeZone } = await this.window(user, query);
    const previousStart = toTimeZoneStartOfDay(addDateKeyDays(first, -query.days), timeZone);
    const [current, previous] = await Promise.all([
      this.repo.getProgressFunnelInRange(user.id, libraryIds, undefined, start, end, filters),
      query.comparePrevious === 'true' ? this.repo.getProgressFunnelInRange(user.id, libraryIds, undefined, previousStart, start, filters) : null,
    ]);
    return { days: query.days, current, previous };
  }

  async completionTimeline(user: RequestUser, query: PlayerStatisticsQueryDto) {
    const { libraryIds, filters, first, last } = await this.window(user, query);
    return this.repo.getActivityCompletionTimeline(user.id, libraryIds, first, last, filters);
  }

  async completionLatency(user: RequestUser, query: PlayerStatisticsQueryDto) {
    const { libraryIds, filters, first, last } = await this.window(user, query);
    return this.repo.getCompletionLatency(user.id, libraryIds, first, last, filters);
  }

  async genreReadingTime(user: RequestUser, query: PlayerStatisticsQueryDto): Promise<UserGenreReadingTimeItem[]> {
    const { libraryIds, filters, start, end } = await this.window(user, query);
    const rows = await this.repo.getGenreSourceTotals(user.id, libraryIds, start, end, filters);
    const genres = new Map<string, UserGenreReadingTimeItem>();
    for (const row of rows) {
      const item = genres.get(row.genre) ?? { genre: row.genre, readingSeconds: 0, bySource: emptySourceBucketRecord() };
      item.readingSeconds += row.seconds;
      item.bySource[toReadingSessionSourceBucket(row.source)] += row.seconds;
      genres.set(row.genre, item);
    }
    return [...genres.values()];
  }
}

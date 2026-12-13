import { Injectable, Logger } from '@nestjs/common';
import type { EnveHearth } from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { ClubHistoryService } from '../club/club-history.service';
import { DashboardWidgetService } from '../dashboard/dashboard-widget.service';

@Injectable()
export class EnveService {
  private readonly logger = new Logger(EnveService.name);

  constructor(
    private readonly dashboard: DashboardWidgetService,
    private readonly clubs: ClubHistoryService,
  ) {}

  async hearth(user: RequestUser): Promise<EnveHearth> {
    const [currentlyReading, readingGoal, agenda] = await Promise.all([
      this.section('currentlyReading', this.dashboard.getResumeBooks(user)),
      this.section('readingGoal', this.dashboard.getReadingGoal(user)),
      this.section('agenda', this.clubs.agenda(user)),
    ]);
    return { currentlyReading, readingGoal, agenda };
  }

  private async section<T>(name: keyof EnveHearth, data: Promise<T>): Promise<T | null> {
    try {
      return await data;
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
      this.logger.warn(`[enve.hearth] [fail] section=${name} errorClass=${errorClass} - section unavailable`);
      return null;
    }
  }
}

import { Test } from '@nestjs/testing';
import { expect, it, vi } from 'vitest';

import type { RequestUser } from '../../common/types/request-user';
import { ClubHistoryService } from '../club/club-history.service';
import { DashboardWidgetService } from '../dashboard/dashboard-widget.service';
import { EnveService } from './enve.service';

it.each(['currentlyReading', 'readingGoal', 'agenda'] as const)('only marks %s unavailable when it fails', async (failed) => {
  const user = { id: 42 } as RequestUser;
  const data = { currentlyReading: { books: [] }, readingGoal: { year: 2026, completedBooks: 14 }, agenda: [] };
  const section = (key: keyof typeof data) =>
    key === failed ? vi.fn().mockRejectedValue(new Error('Temporarily unavailable')) : vi.fn().mockResolvedValue(data[key]);
  const dashboard = { getResumeBooks: section('currentlyReading'), getReadingGoal: section('readingGoal') };
  const clubs = { agenda: section('agenda') };
  const module = await Test.createTestingModule({
    providers: [EnveService, { provide: DashboardWidgetService, useValue: dashboard }, { provide: ClubHistoryService, useValue: clubs }],
  }).compile();
  try {
    expect(await module.get(EnveService).hearth(user)).toEqual({ ...data, [failed]: null });
    for (const load of [dashboard.getResumeBooks, dashboard.getReadingGoal, clubs.agenda]) expect(load).toHaveBeenCalledWith(user);
  } finally {
    await module.close();
  }
});

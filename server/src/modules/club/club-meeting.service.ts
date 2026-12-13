import { BadRequestException, Injectable } from '@nestjs/common';
import type { ClubMeeting } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { ClubAccessService } from './club-access.service';
import { ClubCurrentReadRepository } from './club-current-read.repository';
import type { PlanMeetingDto, MeetingDto, AttendanceDto } from './dto/club.dto';

@Injectable()
export class ClubMeetingService {
  constructor(
    private readonly current: ClubCurrentReadRepository,
    private readonly access: ClubAccessService,
  ) {}

  async get(userId: number, pickId: number): Promise<ClubMeeting | null> {
    const row = await this.current.meeting(userId, pickId);
    return row ? { ...row, startsAt: row.startsAt.toISOString() } : null;
  }

  async plan(user: RequestUser, id: number, { pickId, startsAt, checkpoint }: PlanMeetingDto) {
    const date = new Date(startsAt);
    if (!(date.getTime() > Date.now())) throw new BadRequestException('Choose a future meeting time.');
    const read = await this.access.currentRead(user, id, pickId, 'host');
    return this.current.planMeeting(read, date, checkpoint);
  }

  async cancel(user: RequestUser, id: number, { pickId, meetingId }: MeetingDto) {
    const read = await this.access.currentRead(user, id, pickId, 'host');
    return this.current.cancelMeeting(read, meetingId);
  }

  async attend(user: RequestUser, id: number, { pickId, meetingId, attending }: AttendanceDto) {
    const read = await this.access.currentRead(user, id, pickId, 'member');
    return this.current.setAttendance(read, meetingId, attending);
  }
}

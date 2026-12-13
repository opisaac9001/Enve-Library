import { Module } from '@nestjs/common';
import { BookModule } from '../book/book.module';
import { ClubAccessService } from './club-access.service';
import { ClubCurrentReadRepository } from './club-current-read.repository';
import { ClubHistoryRepository } from './club-history.repository';
import { ClubHistoryService } from './club-history.service';
import { ClubMeetingService } from './club-meeting.service';
import { ClubReadingRepository } from './club-reading.repository';
import { ClubReadingService } from './club-reading.service';
import { ClubController } from './club.controller';
import { ClubRepository } from './club.repository';
import { ClubService } from './club.service';

@Module({
  imports: [BookModule],
  exports: [ClubHistoryService],
  controllers: [ClubController],
  providers: [
    ClubRepository,
    ClubCurrentReadRepository,
    ClubHistoryRepository,
    ClubReadingRepository,
    ClubAccessService,
    ClubHistoryService,
    ClubMeetingService,
    ClubReadingService,
    ClubService,
  ],
})
export class ClubModule {}

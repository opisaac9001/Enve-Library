import { Module } from '@nestjs/common';

import { AchievementModule } from '../achievement/achievement.module';
import { AudiobookChaptersModule } from '../audiobook-chapters/audiobook-chapters.module';
import { BookModule } from '../book/book.module';
import { PathModule } from '../path/path.module';
import { M4bEncoder } from './m4b-encoder';
import { M4bExportController } from './m4b-export.controller';
import { M4bExportService } from './m4b-export.service';
import { AudiobookController } from './audiobook.controller';
import { AudiobookRepository } from './audiobook.repository';
import { AudiobookService } from './audiobook.service';

@Module({
  imports: [AchievementModule, AudiobookChaptersModule, BookModule, PathModule],
  controllers: [AudiobookController, M4bExportController],
  providers: [AudiobookRepository, AudiobookService, M4bEncoder, M4bExportService],
})
export class AudiobookModule {}

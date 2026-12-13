import { Module } from '@nestjs/common';

import { ScannerModule } from '../scanner/scanner.module';
import { QueueController } from './queue.controller';
import { QueueRepository } from './queue.repository';
import { QueueService } from './queue.service';

@Module({
  imports: [ScannerModule],
  controllers: [QueueController],
  providers: [QueueService, QueueRepository],
})
export class QueueModule {}

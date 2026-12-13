import { Module } from '@nestjs/common';

import { BookAliasModule } from '../book-alias/book-alias.module';
import { ClubModule } from '../club/club.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { DiscoveryController } from './discovery.controller';
import { DiscoveryRepository } from './discovery.repository';
import { DiscoveryService } from './discovery.service';
import { EnveController } from './enve.controller';
import { EnveService } from './enve.service';

@Module({
  imports: [BookAliasModule, ClubModule, DashboardModule],
  controllers: [EnveController, DiscoveryController],
  providers: [EnveService, DiscoveryService, DiscoveryRepository],
})
export class EnveModule {}

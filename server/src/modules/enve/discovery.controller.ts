import { Controller, Get, Header, Query } from '@nestjs/common';
import type { EnveDiscovery, EnveDiscoveryTags } from '@bookorbit/types';

import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { DiscoveryService } from './discovery.service';
import { DiscoverDto, DiscoverTagsDto } from './dto/discover.dto';

@Controller('enve')
export class DiscoveryController {
  constructor(private readonly service: DiscoveryService) {}

  @Get('discover/tags')
  @InteractiveOnly()
  @Header('Cache-Control', 'private, no-store')
  tags(@CurrentUser() user: RequestUser, @Query() options: DiscoverTagsDto): Promise<EnveDiscoveryTags> {
    return this.service.searchTags(user, options);
  }

  @Get('discover')
  @InteractiveOnly()
  @Header('Cache-Control', 'private, no-store')
  discover(@CurrentUser() user: RequestUser, @Query() options: DiscoverDto): Promise<EnveDiscovery> {
    return this.service.discover(user, options);
  }
}

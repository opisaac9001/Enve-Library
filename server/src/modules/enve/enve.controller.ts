import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import { ENVE_FEATURES, ENVE_LIBRARY, ENVE_PLAYER_API, type EnveHearth, type EnvePositionBatch } from '@bookorbit/types';

import { MAX_BOOK_QUERY_OFFSET_ROWS } from '../../common/constants/pagination.constants';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BookAliasService } from '../book-alias/book-alias.service';
import { DashboardWidgetService } from '../dashboard/dashboard-widget.service';
import { PositionsDto } from './dto/positions.dto';
import { ListeningService } from '../dashboard/listening.service';
import { EnveService } from './enve.service';

@Controller('enve')
export class EnveController {
  constructor(
    private readonly service: EnveService,
    private readonly listening: ListeningService,
    private readonly aliases: BookAliasService,
    private readonly widgets: DashboardWidgetService,
  ) {}

  @Get('listening')
  @InteractiveOnly()
  @Header('Cache-Control', 'private, no-store')
  listen(@CurrentUser() user: RequestUser) {
    return this.listening.home(user);
  }

  @Get()
  @Public()
  @Header('Cache-Control', 'no-store')
  discover() {
    return { ...ENVE_LIBRARY, features: ENVE_FEATURES };
  }

  @Get('endpoints')
  @Public()
  @Header('Cache-Control', 'no-store')
  endpoints() {
    return { ...ENVE_PLAYER_API, limits: { ...ENVE_PLAYER_API.limits, catalogOffset: MAX_BOOK_QUERY_OFFSET_ROWS } };
  }

  @Post('positions')
  @RouteConfig({ bodyLimit: 4096 })
  @InteractiveOnly()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async positions(@CurrentUser() user: RequestUser, @Body() { bookIds }: PositionsDto): Promise<EnvePositionBatch> {
    const aliases = await this.aliases.resolve(bookIds);
    const targets = bookIds.map((id) => aliases.get(id) ?? id);
    const positions = await this.widgets.getPositions(user, [...new Set(targets)]);
    return {
      books: bookIds.map((bookId, index) => {
        const canonicalBookId = targets[index];
        const current = positions.get(canonicalBookId);
        return current ? { ...current, bookId, canonicalBookId, status: 'available' } : { bookId, status: 'unavailable' };
      }),
    };
  }

  @Get('hearth')
  @InteractiveOnly()
  @Header('Cache-Control', 'private, no-store')
  hearth(@CurrentUser() user: RequestUser): Promise<EnveHearth> {
    return this.service.hearth(user);
  }
}

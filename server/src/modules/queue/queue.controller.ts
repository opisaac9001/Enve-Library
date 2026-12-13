import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, Put } from '@nestjs/common';
import type { EnveQueue } from '@bookorbit/types';

import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { MoveQueueBookDto, QueueBookParamDto } from './dto/queue.dto';
import { QueueService } from './queue.service';

@Controller('enve/queue')
@InteractiveOnly()
export class QueueController {
  constructor(private readonly queue: QueueService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser() user: RequestUser): Promise<EnveQueue> {
    return this.queue.list(user);
  }

  @Put(':bookId')
  @ResolvesMergedBook({ params: ['bookId'] })
  @HttpCode(HttpStatus.NO_CONTENT)
  append(@CurrentUser() user: RequestUser, @Param() params: QueueBookParamDto, @Body() body: unknown): Promise<void> {
    if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)) {
      throw new BadRequestException('Expected an empty body');
    }
    return this.queue.append(user, params.bookId);
  }

  @Put(':bookId/order')
  @ResolvesMergedBook({ params: ['bookId'], body: ['beforeBookId'] })
  @HttpCode(HttpStatus.NO_CONTENT)
  move(@CurrentUser() user: RequestUser, @Param() params: QueueBookParamDto, @Body() body: MoveQueueBookDto): Promise<void> {
    return this.queue.move(user, params.bookId, body.beforeBookId);
  }

  @Delete(':bookId')
  @ResolvesMergedBook({ params: ['bookId'] })
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: RequestUser, @Param() params: QueueBookParamDto): Promise<void> {
    return this.queue.remove(user, params.bookId);
  }
}

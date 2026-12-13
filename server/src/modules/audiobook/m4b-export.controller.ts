import { Controller, Delete, Get, Header, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { Permission } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { M4bExportService } from './m4b-export.service';

@Controller('audiobooks/:bookId/export-m4b')
@RequirePermission(Permission.LibraryDownload)
@ForbidPermission(Permission.DemoRestricted)
export class M4bExportController {
  constructor(private readonly exports: M4bExportService) {}

  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'private, no-store')
  start(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.exports.start(bookId, user);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  status(@Param('bookId', ParseIntPipe) bookId: number, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.exports.status(bookId, id, user);
  }

  @Delete(':id')
  @HttpCode(204)
  cancel(@Param('bookId', ParseIntPipe) bookId: number, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.exports.cancel(bookId, id, user);
  }

  @Get(':id/download')
  @RouteConfig({ compress: false })
  async download(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Res() reply: FastifyReply,
  ) {
    const { filename, size, stream } = await this.exports.download(bookId, id, user);
    if (reply.raw.destroyed) {
      stream.destroy();
      return;
    }
    reply.raw.once('close', () => stream.destroy());
    reply.header('Content-Disposition', contentDispositionHeader('attachment', filename, 'audiobook.m4b'));
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Content-Length', size);
    reply.type('audio/mp4').send(stream);
  }
}

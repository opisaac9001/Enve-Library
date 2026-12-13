import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';

import type { FastifyReply } from 'fastify';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { contentDispositionHeader } from '../../common/utils/content-disposition.utils';
import { parseSingleByteRange } from '../../common/utils/file-range.utils';
import { AudiobookService } from './audiobook.service';
import { CreateAudiobookBookmarkDto } from './dto/create-audiobook-bookmark.dto';
import { PutAudiobookPlaybackStateDto } from './dto/put-audiobook-playback-state.dto';
import { UpdateAudiobookBookmarkDto } from './dto/update-audiobook-bookmark.dto';

const AUDIO_MIME_TYPES: Record<string, string> = {
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  opus: 'audio/ogg; codecs=opus',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

@Controller('audiobooks')
export class AudiobookController {
  constructor(private readonly service: AudiobookService) {}

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/manifest')
  getManifest(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.getManifest(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/assets/:assetId/content')
  @RouteConfig({ compress: false })
  async serveAsset(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('assetId') assetId: string,
    @CurrentUser() user: RequestUser,
    @Headers('range') rangeHeader: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const asset = await this.service.getAsset(bookId, assetId, user);
    const size = asset.sizeBytes;
    const mimeType = AUDIO_MIME_TYPES[asset.format.toLowerCase()] ?? 'application/octet-stream';
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Cache-Control', 'private, no-cache');
    reply.header('Content-Disposition', contentDispositionHeader('inline', basename(asset.absolutePath), 'audiobook'));
    reply.type(mimeType);

    const range = rangeHeader ? parseSingleByteRange(rangeHeader, size) : null;
    if (range?.kind === 'unsatisfiable') {
      reply.status(416).header('Content-Range', `bytes */${size}`).send();
      return;
    }
    if (range?.kind === 'partial') {
      const { start, end } = range;
      reply.status(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${size}`);
      reply.header('Content-Length', end - start + 1);
      reply.send(createReadStream(asset.absolutePath, { start, end }));
      return;
    }

    reply.header('Content-Length', size);
    reply.send(createReadStream(asset.absolutePath));
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/playback-state')
  async getPlaybackState(
    @Param('bookId', ParseIntPipe) bookId: number,
    @CurrentUser() user: RequestUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { state, resetAt } = await this.service.getPlaybackSnapshot(bookId, user);
    reply.header('Cache-Control', 'private, no-store');
    if (!state) {
      reply.status(HttpStatus.NO_CONTENT);
      if (resetAt) reply.header('X-Enve-Playback-Reset-At', resetAt.toISOString());
    }
    return state;
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Put(':bookId/playback-state')
  putPlaybackState(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: PutAudiobookPlaybackStateDto, @CurrentUser() user: RequestUser) {
    return this.service.putPlaybackState(bookId, dto, user);
  }

  @Delete(':bookId/playback-state')
  @HttpCode(HttpStatus.NO_CONTENT)
  deletePlaybackState(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.deletePlaybackState(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Get(':bookId/bookmarks')
  listBookmarks(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.listBookmarks(bookId, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Post(':bookId/bookmarks')
  createBookmark(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: CreateAudiobookBookmarkDto, @CurrentUser() user: RequestUser) {
    return this.service.createBookmark(bookId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Patch(':bookId/bookmarks/:bookmarkId')
  updateBookmark(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('bookmarkId', ParseUUIDPipe) bookmarkId: string,
    @Body() dto: UpdateAudiobookBookmarkDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.updateBookmark(bookId, bookmarkId, dto, user);
  }

  @ResolvesMergedBook({ params: ['bookId'] })
  @Delete(':bookId/bookmarks/:bookmarkId')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteBookmark(
    @Param('bookId', ParseIntPipe) bookId: number,
    @Param('bookmarkId', ParseUUIDPipe) bookmarkId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.deleteBookmark(bookId, bookmarkId, user);
  }
}

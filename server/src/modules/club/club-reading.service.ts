import { ForbiddenException, Injectable } from '@nestjs/common';
import { CLUB_CHECKPOINTS, type ClubThreadPage } from '@bookorbit/types';
import { ClubReadingRepository } from './club-reading.repository';

const PAGE_SIZE = 12;

@Injectable()
export class ClubReadingService {
  constructor(private readonly reading: ClubReadingRepository) {}

  async progress(userId: number, bookId: number) {
    const { status, text, audio } = await this.reading.progress(userId, bookId);
    if (status === 'read') return 100;
    return Math.floor(Math.max(text, audio));
  }

  async position(userId: number, bookId: number, pickId: number) {
    const [progress, offline] = await Promise.all([this.progress(userId, bookId), this.reading.checkpoint(userId, pickId)]);
    return { progress, offline };
  }

  async discussion(userId: number, bookId: number, pickId: number) {
    const position = await this.position(userId, bookId, pickId);
    const allowed = CLUB_CHECKPOINTS.filter((point) => point <= Math.max(position.progress, position.offline));
    const rows = await this.reading.threads(userId, pickId, allowed, PAGE_SIZE + 1);
    const olderCheckpoints: number[] = [];
    const counts = new Map<number, number>();
    const posts = rows
      .sort((a, b) => b.id - a.id)
      .filter(({ checkpoint }) => {
        const count = (counts.get(checkpoint) ?? 0) + 1;
        counts.set(checkpoint, count);
        if (count > PAGE_SIZE) olderCheckpoints.push(checkpoint);
        return count <= PAGE_SIZE;
      });
    return { ...position, posts: posts.map(serializePost), olderCheckpoints };
  }

  async page(userId: number, bookId: number, pickId: number, checkpoint: number, before?: number): Promise<ClubThreadPage> {
    const { progress, offline } = await this.position(userId, bookId, pickId);
    if (checkpoint > Math.max(progress, offline)) throw new ForbiddenException('Checkpoint locked.');
    const rows = await this.reading.thread(userId, pickId, checkpoint, PAGE_SIZE + 1, before);
    return {
      posts: rows.slice(0, PAGE_SIZE).map(serializePost),
      next: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1].id : null,
    };
  }
}

function serializePost(row: Awaited<ReturnType<ClubReadingRepository['thread']>>[number]) {
  return { ...row, postedAt: row.postedAt.toISOString() };
}

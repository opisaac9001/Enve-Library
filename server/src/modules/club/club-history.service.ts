import { Injectable } from '@nestjs/common';
import type { ClubAgenda, ClubArchive, ClubRead } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { ClubAccessService } from './club-access.service';
import { ClubHistoryRepository } from './club-history.repository';
import { ClubReadingService } from './club-reading.service';

const ARCHIVE_PAGE_SIZE = 12;

@Injectable()
export class ClubHistoryService {
  constructor(
    private readonly history: ClubHistoryRepository,
    private readonly books: BookService,
    private readonly access: ClubAccessService,
    private readonly reading: ClubReadingService,
  ) {}

  async agenda(user: RequestUser): Promise<ClubAgenda[]> {
    const rows = await this.history.agenda(user.id);
    const titles = await this.books.visibleBookTitles(
      rows.map((r) => r.bookId),
      user,
    );
    return rows
      .filter((r) => titles.has(r.bookId))
      .map((r) => ({
        ...r,
        title: titles.get(r.bookId) || 'Untitled',
        startsAt: r.startsAt?.toISOString() ?? null,
        finishBy: r.finishBy?.toISOString() ?? null,
      }));
  }

  async posts(user: RequestUser, id: number, pickId: number, checkpoint: number, before?: number) {
    const { pick } = await this.access.selection(user, id, pickId, 'discussion');
    return this.reading.page(user.id, pick.bookId, pickId, checkpoint, before);
  }

  async archive(user: RequestUser, id: number, before?: number): Promise<ClubArchive> {
    await this.access.member(user, id);
    const rows = await this.history.archive(id, ARCHIVE_PAGE_SIZE + 1, before);
    const page = rows.slice(0, ARCHIVE_PAGE_SIZE);
    const titles = await this.books.visibleBookTitles(
      page.map((r) => r.bookId),
      user,
    );
    return {
      picks: page
        .filter((r) => titles.has(r.bookId))
        .map((r) => ({ ...r, title: titles.get(r.bookId) || 'Untitled', closedAt: r.closedAt?.toISOString() ?? null })),
      next: rows.length > ARCHIVE_PAGE_SIZE ? page[ARCHIVE_PAGE_SIZE - 1].id : null,
    };
  }

  async past(user: RequestUser, id: number, pickId: number): Promise<ClubRead> {
    const { pick } = await this.access.selection(user, id, pickId, 'past');
    const titles = await this.books.visibleBookTitles([pick.bookId], user);
    return {
      id: pick.id,
      bookId: pick.bookId,
      title: titles.get(pick.bookId) || 'Untitled',
      finishBy: pick.finishBy?.toISOString() ?? null,
      ...(await this.reading.discussion(user.id, pick.bookId, pickId)),
    };
  }
}

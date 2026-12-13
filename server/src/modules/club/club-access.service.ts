import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { ClubRepository } from './club.repository';

@Injectable()
export class ClubAccessService {
  constructor(
    private readonly clubs: ClubRepository,
    private readonly books: BookService,
  ) {}

  async member(user: RequestUser, id: number) {
    const club = await this.clubs.findMembership(id, user.id);
    if (!club) throw new NotFoundException('Club unavailable.');
    return { id, name: club.name, host: club.ownerId === user.id };
  }

  async requireHost(user: RequestUser, id: number) {
    const club = await this.member(user, id);
    if (!club.host) throw new ForbiddenException('Host only.');
  }

  async selection(user: RequestUser, id: number, pickId: number, phase: 'ballot' | 'reading' | 'past' | 'discussion') {
    const club = await this.member(user, id);
    const pick = await this.clubs.findPick(id, pickId);
    if (!pick || (phase === 'discussion' ? pick.phase === 'ballot' : pick.phase !== phase)) throw new NotFoundException('Pick unavailable.');
    await this.books.verifyBookAccess(pick.bookId, user);
    return { ...club, pick };
  }

  async currentRead(user: RequestUser, clubId: number, pickId: number, role: 'member' | 'host') {
    const club = await this.selection(user, clubId, pickId, 'reading');
    if (role === 'host' && !club.host) throw new ForbiddenException('Host only.');
    return { clubId, pickId, userId: user.id, bookId: club.pick.bookId, role };
  }
}

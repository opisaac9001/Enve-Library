import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { ClubHostCandidates, ClubRoom, ClubSummary } from '@bookorbit/types';
import type { RequestUser } from '../../common/types/request-user';
import { BookService } from '../book/book.service';
import { ClubAccessService } from './club-access.service';
import { ClubCurrentReadRepository } from './club-current-read.repository';
import { ClubMeetingService } from './club-meeting.service';
import { ClubReadingRepository } from './club-reading.repository';
import { ClubReadingService } from './club-reading.service';
import { ClubRepository } from './club.repository';
import type { DiscussDto, StartReadDto, CheckpointDto, RemovePostDto } from './dto/club.dto';

const digest = (code: string) => createHash('sha256').update(code).digest('hex');
const HOST_PAGE_SIZE = 25;

@Injectable()
export class ClubService {
  constructor(
    private readonly clubs: ClubRepository,
    private readonly current: ClubCurrentReadRepository,
    private readonly discussions: ClubReadingRepository,
    private readonly access: ClubAccessService,
    private readonly meetings: ClubMeetingService,
    private readonly books: BookService,
    private readonly reading: ClubReadingService,
  ) {}

  list(user: RequestUser): Promise<ClubSummary[]> {
    return this.clubs.listForMember(user.id);
  }

  async readingClubs(user: RequestUser, bookId: number): Promise<ClubSummary[]> {
    await this.books.verifyBookAccess(bookId, user);
    return this.clubs.listForMember(user.id, bookId);
  }

  create(user: RequestUser, name: string) {
    return this.clubs.create(user.id, name);
  }

  async invite(user: RequestUser, id: number) {
    const code = randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + 48 * 3600000);
    const club = await this.clubs.replaceInvitation(id, user.id, digest(code), expiresAt);
    if (!club) throw new NotFoundException('Club unavailable.');
    return { code };
  }

  join(user: RequestUser, code: string) {
    return this.clubs.join(user.id, digest(code));
  }

  async members(user: RequestUser, id: number, after?: number): Promise<ClubHostCandidates> {
    await this.access.requireHost(user, id);
    const rows = await this.clubs.hostCandidates(id, user.id, HOST_PAGE_SIZE + 1, after);
    return { members: rows.slice(0, HOST_PAGE_SIZE), next: rows.length > HOST_PAGE_SIZE ? rows[HOST_PAGE_SIZE - 1].id : null };
  }

  async transfer(user: RequestUser, id: number, userId: number) {
    await this.access.requireHost(user, id);
    return this.clubs.transfer(id, user.id, userId);
  }

  async room(user: RequestUser, id: number): Promise<ClubRoom> {
    const club = await this.access.member(user, id);
    const { readers, picks } = await this.clubs.room(id, user.id);
    const titles = await this.books.visibleBookTitles(
      picks.map((p) => p.bookId),
      user,
    );
    const room: ClubRoom = { ...club, readers, ballot: [], current: null, restricted: false };
    for (const pick of picks) {
      if (!titles.has(pick.bookId)) {
        if (pick.phase === 'reading') room.restricted = true;
        continue;
      }
      const selection = { id: pick.id, bookId: pick.bookId, title: titles.get(pick.bookId) || 'Untitled' };
      if (pick.phase === 'ballot') room.ballot.push({ ...selection, votes: pick.votes, mine: pick.mine });
      else {
        const [discussion, meeting] = await Promise.all([
          this.reading.discussion(user.id, pick.bookId, pick.id),
          this.meetings.get(user.id, pick.id),
        ]);
        room.current = {
          ...selection,
          ...discussion,
          meeting,
          finishBy: pick.finishBy?.toISOString() ?? null,
        };
      }
    }
    room.ballot.sort((a, b) => b.votes - a.votes);
    return room;
  }

  async nominate(user: RequestUser, id: number, bookId: number) {
    await this.access.member(user, id);
    await this.books.verifyBookAccess(bookId, user);
    return this.clubs.nominate(id, bookId);
  }

  async vote(user: RequestUser, id: number, pickId: number) {
    await this.access.selection(user, id, pickId, 'ballot');
    return this.clubs.vote(id, user.id, pickId);
  }

  async start(user: RequestUser, id: number, { pickId, finishBy, expectedCurrentPickId }: StartReadDto) {
    const club = await this.access.selection(user, id, pickId, 'ballot');
    if (!club.host) throw new ForbiddenException('Host only.');
    if (finishBy && Date.parse(finishBy) <= Date.now()) throw new BadRequestException('Choose a future finish date.');
    return this.clubs.start(id, user.id, pickId, finishBy ? new Date(finishBy) : null, expectedCurrentPickId);
  }

  async discuss(user: RequestUser, id: number, { pickId, checkpoint, body }: DiscussDto) {
    const read = await this.access.currentRead(user, id, pickId, 'member');
    const position = await this.reading.position(user.id, read.bookId, pickId);
    if (checkpoint > Math.max(position.progress, position.offline)) throw new ForbiddenException('Keep reading to post here.');
    return this.current.post(read, checkpoint, body);
  }

  async checkpoint(user: RequestUser, id: number, { pickId, checkpoint }: CheckpointDto) {
    await this.access.selection(user, id, pickId, 'discussion');
    return this.discussions.setCheckpoint(user.id, id, pickId, checkpoint);
  }

  async removePost(user: RequestUser, id: number, { pickId, messageId }: RemovePostDto) {
    const { pick, host } = await this.access.selection(user, id, pickId, 'discussion');
    const { progress, offline } = await this.reading.position(user.id, pick.bookId, pickId);
    const removed = await this.discussions.removePost(id, user.id, host, pickId, messageId, Math.max(progress, offline));
    if (!removed) throw new NotFoundException('Message unavailable.');
  }

  async leave(user: RequestUser, id: number) {
    const club = await this.access.member(user, id);
    if (club.host) throw new ForbiddenException('The host must stay in the club.');
    return this.clubs.leave(id, user.id);
  }

  async finish(user: RequestUser, id: number, pickId: number) {
    const read = await this.access.currentRead(user, id, pickId, 'host');
    return this.current.finish(read);
  }
}

import { ClubMeetingService } from './club-meeting.service';
import { ClubHistoryService } from './club-history.service';
import { Body, Query, Controller, Get, Post, Param, ParseIntPipe, Header, HttpCode } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ResolvesMergedBook } from '../../common/decorators/resolves-merged-book.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { ClubService } from './club.service';
import {
  CreateClubDto,
  HostCandidatesDto,
  TransferHostDto,
  JoinClubDto,
  NominateDto,
  PickDto,
  StartReadDto,
  DiscussDto,
  AttendanceDto,
  MeetingDto,
  PlanMeetingDto,
  RemovePostDto,
  CheckpointDto,
  ArchivePageDto,
  ThreadPageDto,
} from './dto/club.dto';

@Controller('clubs')
@InteractiveOnly()
export class ClubController {
  constructor(
    private readonly clubs: ClubService,
    private readonly meetings: ClubMeetingService,
    private readonly history: ClubHistoryService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser() user: RequestUser) {
    return this.clubs.list(user);
  }

  @Get('reading/:bookId')
  @ResolvesMergedBook({ params: ['bookId'] })
  @Header('Cache-Control', 'private, no-store')
  readingClubs(@CurrentUser() user: RequestUser, @Param('bookId', ParseIntPipe) bookId: number) {
    return this.clubs.readingClubs(user, bookId);
  }

  @Get('agenda')
  @Header('Cache-Control', 'private, no-store')
  agenda(@CurrentUser() user: RequestUser) {
    return this.history.agenda(user);
  }

  @Get(':id/reads/:pickId/posts')
  @Header('Cache-Control', 'private, no-store')
  posts(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('pickId', ParseIntPipe) pickId: number,
    @Query() input: ThreadPageDto,
  ) {
    return this.history.posts(user, id, pickId, Number(input.checkpoint), input.before);
  }

  @Get(':id/archive')
  @Header('Cache-Control', 'private, no-store')
  archive(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Query() input: ArchivePageDto) {
    return this.history.archive(user, id, input.before);
  }

  @Get(':id/archive/:pickId')
  @Header('Cache-Control', 'private, no-store')
  past(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Param('pickId', ParseIntPipe) pickId: number) {
    return this.history.past(user, id, pickId);
  }

  @Post(':id/meeting')
  @HttpCode(204)
  plan(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: PlanMeetingDto) {
    return this.meetings.plan(user, id, input);
  }

  @Post(':id/attend')
  @HttpCode(204)
  attend(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: AttendanceDto) {
    return this.meetings.attend(user, id, input);
  }

  @Post(':id/cancel')
  @HttpCode(204)
  cancel(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: MeetingDto) {
    return this.meetings.cancel(user, id, input);
  }

  @Post(':id/checkpoint')
  @HttpCode(204)
  checkpoint(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: CheckpointDto) {
    return this.clubs.checkpoint(user, id, input);
  }

  @Post(':id/finish')
  @HttpCode(204)
  finish(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: PickDto) {
    return this.clubs.finish(user, id, input.pickId);
  }

  @Post(':id/leave')
  @HttpCode(204)
  leave(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number) {
    return this.clubs.leave(user, id);
  }

  @Post(':id/remove-post')
  @HttpCode(204)
  removePost(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: RemovePostDto) {
    return this.clubs.removePost(user, id, input);
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  room(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number) {
    return this.clubs.room(user, id);
  }

  @Post()
  create(@CurrentUser() user: RequestUser, @Body() input: CreateClubDto) {
    return this.clubs.create(user, input.name);
  }

  @Post('join')
  join(@CurrentUser() user: RequestUser, @Body() input: JoinClubDto) {
    return this.clubs.join(user, input.code);
  }

  @Post(':id/invite')
  @Header('Cache-Control', 'private, no-store')
  invite(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number) {
    return this.clubs.invite(user, id);
  }

  @Get(':id/members')
  @Header('Cache-Control', 'private, no-store')
  members(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Query() input: HostCandidatesDto) {
    return this.clubs.members(user, id, input.after);
  }

  @Post(':id/transfer')
  @HttpCode(204)
  transfer(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: TransferHostDto) {
    return this.clubs.transfer(user, id, input.userId);
  }

  @Post(':id/nominate')
  @ResolvesMergedBook({ body: ['bookId'] })
  nominate(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: NominateDto) {
    return this.clubs.nominate(user, id, input.bookId);
  }

  @Post(':id/vote')
  @HttpCode(204)
  vote(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: PickDto) {
    return this.clubs.vote(user, id, input.pickId);
  }

  @Post(':id/start')
  @HttpCode(204)
  start(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: StartReadDto) {
    return this.clubs.start(user, id, input);
  }

  @Post(':id/discuss')
  @HttpCode(204)
  discuss(@CurrentUser() user: RequestUser, @Param('id', ParseIntPipe) id: number, @Body() input: DiscussDto) {
    return this.clubs.discuss(user, id, input);
  }
}

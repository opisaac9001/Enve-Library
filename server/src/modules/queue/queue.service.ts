import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ENVE_QUEUE_LIMIT, type EnveQueue } from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import type { RequestUser } from '../../common/types/request-user';
import { ScanGateway } from '../scanner/scan.gateway';
import { QueueRepository } from './queue.repository';

@Injectable()
export class QueueService {
  constructor(
    private readonly repository: QueueRepository,
    private readonly libraryScope: LibraryScopeService,
    private readonly gateway: ScanGateway,
  ) {}

  async list(user: RequestUser): Promise<EnveQueue> {
    const libraryIds = await this.libraryScope.visibleIdsOrAll(user);
    return { books: await this.repository.list(user, libraryIds) };
  }

  async append(user: RequestUser, bookId: number): Promise<void> {
    const libraryIds = await this.libraryScope.visibleIdsOrAll(user);
    const result = await this.repository.append(user, libraryIds, bookId);
    if (result === 'missing') throw new NotFoundException('Book not found');
    if (result === 'full') throw new ConflictException(`Up next holds up to ${ENVE_QUEUE_LIMIT} books`);
    if (result === 'added') this.gateway.emitQueueChanged(user.id);
  }

  async move(user: RequestUser, bookId: number, beforeBookId: number | null): Promise<void> {
    const libraryIds = await this.libraryScope.visibleIdsOrAll(user);
    const result = await this.repository.move(user, libraryIds, bookId, beforeBookId);
    if (result === 'missing') throw new NotFoundException('Book not found in Up next');
    if (result === 'moved') this.gateway.emitQueueChanged(user.id);
  }

  async remove(user: RequestUser, bookId: number): Promise<void> {
    if (await this.repository.remove(user.id, bookId)) this.gateway.emitQueueChanged(user.id);
  }
}

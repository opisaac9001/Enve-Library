import { Injectable } from '@nestjs/common';
import type { EnveDiscovery, EnveDiscoveryTags } from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { visibleIdsOrAllForPlace } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { DiscoveryRepository } from './discovery.repository';
import type { DiscoverDto, DiscoverTagsDto } from './dto/discover.dto';

@Injectable()
export class DiscoveryService {
  constructor(
    private readonly repository: DiscoveryRepository,
    private readonly libraryScope: LibraryScopeService,
  ) {}

  async discover(user: RequestUser, options: DiscoverDto): Promise<EnveDiscovery> {
    const libraryIds = await visibleIdsOrAllForPlace(this.libraryScope, user, 'shelves');
    const { rows, selectedTags } = await this.repository.findBooks(user, libraryIds, options);
    const ids = rows.slice(0, options.limit).map((row) => row.id);
    const books = await this.repository.loadEditions(user.id, ids);
    return { books, hasMore: rows.length > options.limit, ...(selectedTags && { selectedTags }) };
  }

  async searchTags(user: RequestUser, options: DiscoverTagsDto): Promise<EnveDiscoveryTags> {
    const libraryIds = await visibleIdsOrAllForPlace(this.libraryScope, user, 'shelves');
    const rows = await this.repository.findTags(user, libraryIds, options);
    return { tags: rows.slice(0, options.limit), hasMore: rows.length > options.limit };
  }
}

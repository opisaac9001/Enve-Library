import { Injectable } from '@nestjs/common';
import type { EnveListening } from '@bookorbit/types';
import { withoutHiddenLibraries } from '../../common/library-visibility/library-visibility';
import type { RequestUser } from '../../common/types/request-user';
import { LibraryService } from '../library/library.service';
import { resolveDashboardLibraryIds } from './dashboard-library-scope';
import { resolveReaderClock } from './dashboard-widget.calculations';
import { ListeningRepository } from './listening.repository';

@Injectable()
export class ListeningService {
  constructor(
    private readonly library: LibraryService,
    private readonly repository: ListeningRepository,
  ) {}

  async home(user: RequestUser): Promise<EnveListening> {
    const ids = resolveDashboardLibraryIds(await this.library.findAccessibleLibraryIds(user), user);
    const filters = user.isSuperuser ? undefined : user.contentFilters;
    const [shelves, days] = await Promise.all([
      this.repository.shelves(user.id, withoutHiddenLibraries(ids, user, 'shelves'), filters),
      this.repository.week(user.id, withoutHiddenLibraries(ids, user, 'stats'), resolveReaderClock(user.settings?.timezone), filters),
    ]);
    return { ...shelves, days };
  }
}

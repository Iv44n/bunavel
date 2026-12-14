import { inject } from 'bunavel';
import { QueryHandler, type IQueryHandler } from 'bunavel/cqrs';
import { CatsRepository } from '../cats.repository';
import { CatAdopted } from '../events/cat-adopted.event';
import type { HistoryEntry } from '../interfaces/history-entry.interface';
import type { CatEvent } from '../models/cat.model';
import { GetCatHistory } from './get-cat-history.query';

/** Each event gets an explicit type name, so renaming or minifying a class can't change it. */
function toEntry(event: CatEvent): HistoryEntry {
  if (event instanceof CatAdopted)
    return { type: 'CatAdopted', catId: event.catId, owner: event.owner };

  return { type: 'CatRenamed', catId: event.catId, name: event.name };
}

@QueryHandler(GetCatHistory)
export class GetCatHistoryHandler implements IQueryHandler<GetCatHistory> {
  private readonly repository = inject(CatsRepository);

  async execute({ catId }: GetCatHistory) {
    const events = await this.repository.findHistory(catId);

    return events.map(toEntry);
  }
}

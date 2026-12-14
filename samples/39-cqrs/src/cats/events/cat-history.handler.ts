import { inject } from 'bunavel';
import { EventsHandler, type IEventHandler } from 'bunavel/cqrs';
import { CatsRepository } from '../cats.repository';
import { CatAdopted } from './cat-adopted.event';
import { CatRenamed } from './cat-renamed.event';

/** Keeps every published cat event, so a cat's history can be read and replayed. */
@EventsHandler(CatAdopted, CatRenamed)
export class CatHistoryHandler implements IEventHandler<CatAdopted | CatRenamed> {
  private readonly repository = inject(CatsRepository);

  handle(event: CatAdopted | CatRenamed) {
    return this.repository.appendHistory(event.catId, event);
  }
}

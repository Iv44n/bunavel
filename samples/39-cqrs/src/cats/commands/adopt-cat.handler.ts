import { NotFoundException, inject } from 'bunavel';
import { CommandHandler, EventPublisher, type ICommandHandler } from 'bunavel/cqrs';
import { CatsRepository } from '../cats.repository';
import { AdoptCat } from './adopt-cat.command';

@CommandHandler(AdoptCat)
export class AdoptCatHandler implements ICommandHandler<AdoptCat> {
  private readonly repository = inject(CatsRepository);
  private readonly publisher = inject(EventPublisher);

  async execute({ catId, owner }: AdoptCat) {
    // The in-memory repository hands back its stored instance; a real one loads a fresh aggregate
    // from the database on every call, so concurrent commands never share an object.
    const found = await this.repository.findOne(catId);

    if (!found) throw new NotFoundException(`Cat ${catId} not found`);

    // Merged with the event bus, so commit() publishes what the aggregate recorded.
    const cat = this.publisher.mergeObjectContext(found);

    cat.adopt(owner); // records CatAdopted, or throws 409 with nothing recorded
    await this.repository.save(cat);
    await cat.commit(); // publishes CatAdopted: the history handler and the welcome saga see it

    return cat;
  }
}

import { NotFoundException, inject } from 'bunavel';
import { CommandHandler, EventPublisher, type ICommandHandler } from 'bunavel/cqrs';
import { CatsRepository } from '../cats.repository';
import { RenameCat } from './rename-cat.command';

@CommandHandler(RenameCat)
export class RenameCatHandler implements ICommandHandler<RenameCat> {
  private readonly repository = inject(CatsRepository);
  private readonly publisher = inject(EventPublisher);

  async execute({ catId, name }: RenameCat) {
    // The in-memory repository hands back its stored instance; a real one loads a fresh aggregate
    // from the database on every call, so concurrent commands never share an object.
    const found = await this.repository.findOne(catId);

    if (!found) throw new NotFoundException(`Cat ${catId} not found`);

    const cat = this.publisher.mergeObjectContext(found);

    cat.rename(name); // the same name records nothing, so commit() publishes nothing
    await this.repository.save(cat);
    await cat.commit();

    return cat;
  }
}

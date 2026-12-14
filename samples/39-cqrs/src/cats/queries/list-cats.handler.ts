import { inject } from 'bunavel';
import { QueryHandler, type IQueryHandler } from 'bunavel/cqrs';
import { CatsRepository } from '../cats.repository';
import { ListCats } from './list-cats.query';

@QueryHandler(ListCats)
export class ListCatsHandler implements IQueryHandler<ListCats> {
  private readonly repository = inject(CatsRepository);

  async execute({ onlyAvailable }: ListCats) {
    const cats = await this.repository.findAll();

    return onlyAvailable ? cats.filter((cat) => !cat.owner) : cats;
  }
}

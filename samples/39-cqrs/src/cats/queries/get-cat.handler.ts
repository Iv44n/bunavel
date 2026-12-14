import { inject } from 'bunavel';
import { QueryHandler, type IQueryHandler } from 'bunavel/cqrs';
import { CatsRepository } from '../cats.repository';
import { GetCat } from './get-cat.query';

@QueryHandler(GetCat)
export class GetCatHandler implements IQueryHandler<GetCat> {
  private readonly repository = inject(CatsRepository);

  execute({ id }: GetCat) {
    return this.repository.findOne(id);
  }
}

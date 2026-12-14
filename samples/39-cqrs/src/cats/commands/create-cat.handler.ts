import { inject } from 'bunavel';
import { CommandHandler, type ICommandHandler } from 'bunavel/cqrs';
import { CatsRepository } from '../cats.repository';
import { CreateCat } from './create-cat.command';

@CommandHandler(CreateCat)
export class CreateCatHandler implements ICommandHandler<CreateCat> {
  private readonly repository = inject(CatsRepository);

  execute({ name }: CreateCat) {
    return this.repository.create(name);
  }
}

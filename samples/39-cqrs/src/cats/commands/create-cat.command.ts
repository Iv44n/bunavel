import { Command } from 'bunavel/cqrs';
import type { Cat } from '../models/cat.model';

/** Resolves to the new Cat: `Command<Cat>` types commandBus.execute() and the handler. */
export class CreateCat extends Command<Cat> {
  constructor(readonly name: string) {
    super();
  }
}

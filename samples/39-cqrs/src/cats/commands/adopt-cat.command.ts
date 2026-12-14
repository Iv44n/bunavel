import { Command } from 'bunavel/cqrs';
import type { Cat } from '../models/cat.model';

export class AdoptCat extends Command<Cat> {
  constructor(
    readonly catId: number,
    readonly owner: string,
  ) {
    super();
  }
}

import { Command } from 'bunavel/cqrs';
import type { Cat } from '../models/cat.model';

export class RenameCat extends Command<Cat> {
  constructor(
    readonly catId: number,
    readonly name: string,
  ) {
    super();
  }
}

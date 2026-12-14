import { Query } from 'bunavel/cqrs';
import type { Cat } from '../models/cat.model';

export class GetCat extends Query<Cat | undefined> {
  constructor(readonly id: number) {
    super();
  }
}

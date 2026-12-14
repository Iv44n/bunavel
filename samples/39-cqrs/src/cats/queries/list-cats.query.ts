import { Query } from 'bunavel/cqrs';
import type { Cat } from '../models/cat.model';

/** All cats, or only those still looking for a home. */
export class ListCats extends Query<Cat[]> {
  constructor(readonly onlyAvailable = false) {
    super();
  }
}

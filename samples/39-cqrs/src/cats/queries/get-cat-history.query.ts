import { Query } from 'bunavel/cqrs';
import type { HistoryEntry } from '../interfaces/history-entry.interface';

export class GetCatHistory extends Query<HistoryEntry[]> {
  constructor(readonly catId: number) {
    super();
  }
}

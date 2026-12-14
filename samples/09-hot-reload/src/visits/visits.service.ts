import { Injectable } from 'bunavel';
import { hotState } from '../common/hot-state';

@Injectable()
export class VisitsService {
  // The service is rebuilt on every reload; the Map it points at is not.
  private readonly visits = hotState('visits', () => new Map<string, number>());

  record(page: string): number {
    const count = (this.visits.get(page) ?? 0) + 1;

    this.visits.set(page, count);

    return count;
  }

  all(): Record<string, number> {
    return Object.fromEntries(this.visits);
  }
}

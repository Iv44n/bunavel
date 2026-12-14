import { Injectable } from 'bunavel';

/** Whether an operator has taken this instance out of rotation (to drain it before a migration...). */
@Injectable()
export class MaintenanceService {
  private since: Date | undefined;

  get enabled(): boolean {
    return this.since !== undefined;
  }

  get startedAt(): Date | undefined {
    return this.since;
  }

  set(enabled: boolean): void {
    this.since = enabled ? (this.since ?? new Date()) : undefined;
  }
}

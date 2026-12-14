import { Injectable } from 'bunavel';

/** Records when things load, so the app (and the tests) can see what boot did and didn't do. */
@Injectable()
export class LoadLog {
  readonly events: string[] = [];

  add(event: string): void {
    this.events.push(event);
  }
}

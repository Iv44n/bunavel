import { Injectable } from 'bunavel';
import { trace } from 'bunavel/telemetry';
import type { Cat } from './interfaces/cat.interface';

/** Stands in for a database. Each query is wrapped in a span, since there is no automatic one. */
@Injectable()
export class CatsRepository {
  private readonly cats = new Map<number, Cat>(
    [
      { id: 1, name: 'Tom', breed: 'tabby', adopted: false },
      { id: 2, name: 'Felix', breed: 'tuxedo', adopted: false },
      { id: 3, name: 'Luna', breed: 'tabby', adopted: false },
    ].map((cat) => [cat.id, cat]),
  );

  findAll(): Cat[] {
    return [...this.cats.values()];
  }

  find(id: number): Promise<Cat | undefined> {
    return trace.startActiveSpan('db.cats.find', async (span) => {
      span?.setAttributes({ 'db.system': 'memory', 'db.operation.name': 'find' });
      await Bun.sleep(2);

      return this.cats.get(id);
    });
  }
}

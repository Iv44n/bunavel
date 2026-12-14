import { ConflictException, Injectable, NotFoundException, inject } from 'bunavel';
import { InjectLogger, Logger } from 'bunavel/logger';
import { Metrics, Span, trace } from 'bunavel/telemetry';
import { CatsRepository } from './cats.repository';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  @InjectLogger() private readonly log!: Logger;
  private readonly cats = inject(CatsRepository);
  private readonly metrics = inject(Metrics);
  // Instruments are created once, as fields. Attributes stay few and bounded (a breed, never an id).
  private readonly adopted = this.metrics.counter('cats.adopted', {
    description: 'Cats adopted.',
  });
  private readonly lookups = this.metrics.histogram('cats.lookup.duration', {
    description: 'Time to load one cat.',
    unit: 's',
  });

  constructor() {
    // Read at each collection (a scrape or an export), not on every change.
    this.metrics.observableGauge(
      'cats.available',
      () => this.cats.findAll().filter((cat) => !cat.adopted).length,
      { description: 'Cats waiting for a home.' },
    );
  }

  findAll(): Cat[] {
    return this.cats.findAll();
  }

  /** Runs in a span of its own, 'CatsService.findOne', a child of the request's span. */
  @Span()
  async findOne(id: number): Promise<Cat> {
    trace.active()?.setAttribute('cat.id', id);
    const started = performance.now();
    const cat = await this.cats.find(id);

    this.lookups.record((performance.now() - started) / 1000, { found: cat !== undefined });

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    // Carries requestId, traceId and spanId.
    this.log.info('cat loaded', { catId: id });

    return cat;
  }

  @Span('cats.adopt', { attributes: { 'cats.channel': 'web' } })
  async adopt(id: number, adopter: string): Promise<Cat> {
    const cat = await this.findOne(id);

    if (cat.adopted) {
      trace.active()?.addEvent('adoption.rejected', { reason: 'already adopted' });
      throw new ConflictException(`${cat.name} already has a home`);
    }

    cat.adopted = true;
    this.adopted.add(1, { breed: cat.breed });
    this.log.info('cat adopted', { catId: id, adopter });

    return cat;
  }
}

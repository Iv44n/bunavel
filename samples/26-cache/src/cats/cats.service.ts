import { Injectable, NotFoundException, inject } from 'bunavel';
import { Cache } from 'bunavel/redis';
import { CatsRepository } from './cats.repository';
import type { CreateCat, UpdateCat } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

const key = (id: number) => `cat:${id}`;

@Injectable()
export class CatsService {
  private readonly cache = inject(Cache);
  private readonly cats = inject(CatsRepository);

  findAll(): Cat[] {
    return this.cats.findAll();
  }

  /** Whether the next findOne(id) will be served from the cache. */
  isCached(id: number): Promise<boolean> {
    return this.cache.has(key(id));
  }

  /**
   * Served from the cache for 30 seconds after the first lookup. Concurrent misses share one
   * lookup, and a missing cat (undefined) isn't cached.
   */
  async findOne(id: number): Promise<Cat> {
    const cat = await this.cache.wrap(key(id), 30, () => this.cats.findOne(id));

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  create(input: CreateCat): Cat {
    return this.cats.create(input);
  }

  async update(id: number, input: UpdateCat): Promise<Cat> {
    const cat = this.cats.update(id, input);

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    // Invalidate, so the next read sees the change.
    await this.cache.del(key(id));

    return cat;
  }

  async remove(id: number): Promise<void> {
    if (!this.cats.remove(id)) throw new NotFoundException(`Cat ${id} not found`);

    await this.cache.del(key(id));
  }
}

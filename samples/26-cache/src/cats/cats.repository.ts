import { Injectable } from 'bunavel';
import type { CreateCat, UpdateCat } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

/** Stands in for a slow database: every lookup takes `delayMs` and is counted. */
@Injectable()
export class CatsRepository {
  private readonly rows = new Map<number, Cat>();
  private nextId = 1;
  delayMs = 100;
  loads = 0;

  async findOne(id: number): Promise<Cat | undefined> {
    this.loads++;
    await Bun.sleep(this.delayMs);

    return this.rows.get(id);
  }

  findAll(): Cat[] {
    return [...this.rows.values()];
  }

  create(input: CreateCat): Cat {
    const cat = { id: this.nextId++, ...input };

    this.rows.set(cat.id, cat);

    return cat;
  }

  update(id: number, input: UpdateCat): Cat | undefined {
    const cat = this.rows.get(id);

    if (!cat) return undefined;

    const updated = { ...cat, ...input };

    this.rows.set(id, updated);

    return updated;
  }

  remove(id: number): boolean {
    return this.rows.delete(id);
  }
}

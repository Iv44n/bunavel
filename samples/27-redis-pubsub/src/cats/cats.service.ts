import { Injectable, NotFoundException, inject } from 'bunavel';
import { RedisPubSub } from 'bunavel/redis';
import {
  CAT_CREATED,
  CAT_DELETED,
  type CatCreatedEvent,
  type CatDeletedEvent,
} from './cats.events';
import type { CreateCat } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  private readonly pubsub = inject(RedisPubSub);
  private readonly cats = new Map<number, Cat>();
  private nextId = 1;

  findAll(): Cat[] {
    return [...this.cats.values()];
  }

  findOne(id: number): Cat {
    const cat = this.cats.get(id);

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  async create(input: CreateCat): Promise<Cat> {
    const cat = { id: this.nextId++, ...input };

    this.cats.set(cat.id, cat);
    // Every instance subscribed to the channel hears it, this one included.
    await this.pubsub.publishJson(CAT_CREATED, cat satisfies CatCreatedEvent);

    return cat;
  }

  async remove(id: number): Promise<void> {
    if (!this.cats.delete(id)) throw new NotFoundException(`Cat ${id} not found`);

    await this.pubsub.publishJson(CAT_DELETED, { id } satisfies CatDeletedEvent);
  }
}

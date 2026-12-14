import { ConflictException, Injectable, NotFoundException, inject } from 'bunavel';
import { EventEmitter } from 'bunavel/events';
import type { CreateCat, VetVisitInput } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

/**
 * Keeps the cats and announces what happens to them. It knows nothing about the notifications
 * or the audit log: they listen for its events.
 */
@Injectable()
export class CatsService {
  private readonly events = inject(EventEmitter);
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

  create({ name }: CreateCat): Cat {
    const cat: Cat = { id: this.nextId++, name };

    this.cats.set(cat.id, cat);
    // emit() calls the listeners synchronously and never throws because of one.
    this.events.emit('cat.created', cat);

    return cat;
  }

  async adopt(id: number, owner: string): Promise<Cat> {
    const cat = this.findOne(id);

    if (cat.owner) throw new ConflictException(`${cat.name} already has a home`);

    cat.owner = owner;
    // emitAsync() waits for every listener, async ones included, before the response goes out.
    await this.events.emitAsync('cat.adopted', { cat, owner });

    return cat;
  }

  visitVet(id: number, { kind, vet }: VetVisitInput): Cat {
    const cat = this.findOne(id);

    this.events.emit(kind === 'checkup' ? 'cat.vet.checkup' : 'cat.vet.vaccination', { cat, vet });

    return cat;
  }
}

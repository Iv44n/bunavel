import type { Cat } from './interfaces/cat.interface';

export class CatsService {
  private readonly cats = new Map<number, Cat>();
  private nextId = 1;

  findAll(): Cat[] {
    return [...this.cats.values()];
  }

  findOne(id: number): Cat | undefined {
    return this.cats.get(id);
  }

  create(name: string, ownerId: string): Cat {
    const cat = { id: this.nextId++, name, ownerId };

    this.cats.set(cat.id, cat);

    return cat;
  }

  rename(cat: Cat, name: string): Cat {
    cat.name = name;

    return cat;
  }

  remove(id: number): boolean {
    return this.cats.delete(id);
  }
}

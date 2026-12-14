import { PubSub } from 'bunavel/graphql';
import type { CreateCat } from './dto/create-cat.schema';
import type { Cat } from './interfaces/cat.interface';

export type CatEvents = {
  catAdded: { catAdded: Cat };
};

export class CatsService {
  readonly pubSub = new PubSub<CatEvents>();
  private readonly cats = new Map<string, Cat>();
  private nextId = 1;

  constructor() {
    this.create({ name: 'Tom', age: 3, ownerId: '1' });
    this.create({ name: 'Felix', age: 5, nickname: 'Fe', ownerId: '2' });
    this.create({ name: 'Mittens', age: 1, ownerId: '1' });
  }

  findAll(): Cat[] {
    return [...this.cats.values()];
  }

  findOne(id: string): Cat | undefined {
    return this.cats.get(id);
  }

  search(term: string): Cat[] {
    return this.findAll().filter((cat) => cat.name.toLowerCase().includes(term));
  }

  create(input: CreateCat): Cat {
    const cat: Cat = { ...input, id: String(this.nextId++) };

    this.cats.set(cat.id, cat);
    this.pubSub.publish('catAdded', { catAdded: cat });

    return cat;
  }

  remove(id: string): boolean {
    return this.cats.delete(id);
  }
}

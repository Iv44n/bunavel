import { Injectable } from 'bunavel';
import { Cat, type CatEvent } from './models/cat.model';

/** In-memory storage for the aggregates and the events published about them. */
@Injectable()
export class CatsRepository {
  private readonly cats = new Map<number, Cat>();
  private readonly history = new Map<number, CatEvent[]>();
  private nextId = 1;

  async create(name: string): Promise<Cat> {
    const cat = new Cat(this.nextId++, name);

    this.cats.set(cat.id, cat);

    return cat;
  }

  async findOne(id: number): Promise<Cat | undefined> {
    return this.cats.get(id);
  }

  async findAll(): Promise<Cat[]> {
    return [...this.cats.values()];
  }

  async save(cat: Cat): Promise<void> {
    this.cats.set(cat.id, cat);
  }

  async appendHistory(catId: number, event: CatEvent): Promise<void> {
    this.history.set(catId, [...(this.history.get(catId) ?? []), event]);
  }

  async findHistory(catId: number): Promise<CatEvent[]> {
    return this.history.get(catId) ?? [];
  }
}

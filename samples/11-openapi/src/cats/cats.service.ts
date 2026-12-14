import { Injectable } from 'bunavel';
import type { Cat, CreateCatDto } from './dto/cat.dto';

@Injectable()
export class CatsService {
  private readonly cats = new Map<number, Cat>([
    [1, { id: 1, name: 'Tom', age: 3, breed: 'Tabby' }],
  ]);
  private nextId = 2;

  create(input: CreateCatDto): Cat {
    const cat = { id: this.nextId++, ...input };

    this.cats.set(cat.id, cat);

    return cat;
  }

  findAll(breed: Cat['breed'] | undefined, limit: number): Cat[] {
    return [...this.cats.values()].filter((cat) => !breed || cat.breed === breed).slice(0, limit);
  }

  findOne(id: number): Cat | undefined {
    return this.cats.get(id);
  }

  remove(id: number): boolean {
    return this.cats.delete(id);
  }
}

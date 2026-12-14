import { Injectable } from 'bunavel';
import type { CreateCatDto } from './dto/create-cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  private readonly cats = new Map<number, Cat>();
  private nextId = 1;

  create(input: CreateCatDto): Cat {
    const cat = { id: this.nextId++, ...input };

    this.cats.set(cat.id, cat);

    return cat;
  }

  findAll(limit = Infinity): Cat[] {
    return [...this.cats.values()].slice(0, limit);
  }

  findOne(id: number): Cat | undefined {
    return this.cats.get(id);
  }

  remove(id: number): boolean {
    return this.cats.delete(id);
  }
}

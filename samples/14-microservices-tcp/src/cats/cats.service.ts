import { Injectable, NotFoundException } from 'bunavel';
import type { AdoptCatDto } from './dto/adopt-cat.dto';
import type { CreateCatDto } from './dto/create-cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  private readonly cats = new Map<number, Cat>();
  private nextId = 1;

  create(input: CreateCatDto): Cat {
    const cat = { id: this.nextId++, ...input, adoptedBy: null };

    this.cats.set(cat.id, cat);

    return cat;
  }

  findAll(): Cat[] {
    return [...this.cats.values()];
  }

  /** A NotFoundException thrown in a handler replies `{ status: 'error', statusCode: 404, ... }`. */
  findOne(id: number): Cat {
    const cat = this.cats.get(id);

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  adopt({ id, adopter }: AdoptCatDto): void {
    const cat = this.cats.get(id);

    if (cat && !cat.adoptedBy) cat.adoptedBy = adopter;
  }
}

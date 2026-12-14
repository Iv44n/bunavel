import { Injectable, NotFoundException, inject } from 'bunavel';
import { Transactional } from 'bunavel/prisma';
import type { Cat } from '../generated/prisma/client';
import { OwnersService } from '../owners/owners.service';
import { CatsRepository } from './cats.repository';
import type { CreateCat, UpdateCat } from './dto/cat.dto';

@Injectable()
export class CatsService {
  private readonly cats = inject(CatsRepository);
  private readonly owners = inject(OwnersService);

  findAll(): Promise<Cat[]> {
    return this.cats.findAll();
  }

  async findOne(id: number): Promise<Cat> {
    const cat = await this.cats.findOne(id);

    // The same answer as PrismaErrors gives update() and delete() on a missing cat.
    if (!cat) throw new NotFoundException('Cat not found');

    return cat;
  }

  create(input: CreateCat): Promise<Cat> {
    return this.cats.create(input);
  }

  update(id: number, input: UpdateCat): Promise<Cat> {
    return this.cats.update(id, input);
  }

  remove(id: number): Promise<void> {
    return this.cats.remove(id);
  }

  /**
   * Bumps the owner's cat count and gives them the cat in one transaction. Both repositories query
   * through their injected client, which joins it, so neither takes a `tx` argument, and an
   * unknown cat (P2025, a 404) rolls back the owner's new count too.
   */
  @Transactional()
  async adopt(id: number, ownerId: number): Promise<Cat> {
    await this.owners.addCat(ownerId);

    return this.cats.setOwner(id, ownerId);
  }
}

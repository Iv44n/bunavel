import { Injectable, NotFoundException, inject } from 'bunavel';
import { Transactional } from 'bunavel/drizzle';
import type { Cat } from '../database/schema';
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

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  create(input: CreateCat): Promise<Cat> {
    return this.cats.create(input);
  }

  async update(id: number, input: UpdateCat): Promise<Cat> {
    const cat = await this.cats.update(id, input);

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  async remove(id: number): Promise<void> {
    if (!(await this.cats.remove(id))) throw new NotFoundException(`Cat ${id} not found`);
  }

  /**
   * Bumps the owner's cat count and gives them the cat in one transaction. Both repositories query
   * through their injected database, which joins it, so neither takes a `tx` argument, and an
   * unknown cat rolls back the owner's new count too.
   */
  @Transactional()
  async adopt(id: number, ownerId: number): Promise<Cat> {
    await this.owners.addCat(ownerId);
    const cat = await this.cats.setOwner(id, ownerId);

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }
}

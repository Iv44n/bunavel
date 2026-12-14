import { Injectable, NotFoundException, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { OwnersService } from '../owners/owners.service';
import { CatsRepository } from './cats.repository';
import type { CreateCat, UpdateCat } from './dto/cat.dto';
import type { Cat } from './interfaces/cat.interface';

@Injectable()
export class CatsService {
  private readonly sql = inject(Sql);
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
   * Bumps the owner's cat count and gives them the cat in one sql.begin() transaction: it commits
   * when the callback resolves, and an unknown cat rolls back the owner's new count too.
   */
  adopt(id: number, ownerId: number): Promise<Cat> {
    return this.sql.begin(async (tx) => {
      await this.owners.addCat(ownerId, tx);

      if (!(await this.cats.setOwner(id, ownerId, tx))) {
        throw new NotFoundException(`Cat ${id} not found`);
      }

      return (await this.cats.findOne(id, tx))!;
    });
  }
}

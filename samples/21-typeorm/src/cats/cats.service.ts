import { Injectable, NotFoundException, inject } from 'bunavel';
import { InjectRepository, Transactional } from 'bunavel/typeorm';
import type { Repository } from 'typeorm';
import { OwnersService } from '../owners/owners.service';
import { Cat } from './cat.entity';
import type { CreateCat, UpdateCat } from './dto/cat.dto';

@Injectable()
export class CatsService {
  @InjectRepository(Cat) private readonly cats!: Repository<Cat>;
  private readonly owners = inject(OwnersService);

  findAll(): Promise<Cat[]> {
    return this.cats.find({ order: { id: 'ASC' } });
  }

  async findOne(id: number): Promise<Cat> {
    const cat = await this.cats.findOneBy({ id });

    if (!cat) throw new NotFoundException(`Cat ${id} not found`);

    return cat;
  }

  create(input: CreateCat): Promise<Cat> {
    return this.cats.save(this.cats.create({ ...input, owner: null }));
  }

  async update(id: number, input: UpdateCat): Promise<Cat> {
    const cat = await this.findOne(id);

    return this.cats.save(this.cats.merge(cat, input));
  }

  async remove(id: number): Promise<void> {
    const result = await this.cats.delete(id);

    if (!result.affected) throw new NotFoundException(`Cat ${id} not found`);
  }

  /**
   * Bumps the owner's cat count and gives them the cat, in one transaction. OwnersService's
   * repository joins it, so an unknown cat rolls back the owner's new count too.
   */
  @Transactional()
  async adopt(id: number, ownerId: number): Promise<Cat> {
    await this.owners.addCat(ownerId);
    const result = await this.cats.update(id, { owner: { id: ownerId } });

    if (!result.affected) throw new NotFoundException(`Cat ${id} not found`);

    return this.findOne(id);
  }
}

import { Injectable, NotFoundException } from 'bunavel';
import { InjectRepository } from 'bunavel/typeorm';
import type { Repository } from 'typeorm';
import { Owner } from './owner.entity';

@Injectable()
export class OwnersService {
  @InjectRepository(Owner) private readonly owners!: Repository<Owner>;

  create(name: string): Promise<Owner> {
    return this.owners.save(this.owners.create({ name }));
  }

  async findOne(id: number): Promise<Owner> {
    const owner = await this.owners.findOneBy({ id });

    if (!owner) throw new NotFoundException(`Owner ${id} not found`);

    return owner;
  }

  /** Inside a transaction the injected repository writes in it, so this joins the caller's. */
  async addCat(id: number): Promise<void> {
    const result = await this.owners.increment({ id }, 'catCount', 1);

    if (!result.affected) throw new NotFoundException(`Owner ${id} not found`);
  }
}

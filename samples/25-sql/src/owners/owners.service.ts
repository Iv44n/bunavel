import { Injectable, NotFoundException, inject } from 'bunavel';
import type { Sql } from 'bunavel/sql';
import type { Owner } from './interfaces/owner.interface';
import { OwnersRepository } from './owners.repository';

@Injectable()
export class OwnersService {
  private readonly owners = inject(OwnersRepository);

  create(name: string): Promise<Owner> {
    return this.owners.create(name);
  }

  async findOne(id: number): Promise<Owner> {
    const owner = await this.owners.findOne(id);

    if (!owner) throw new NotFoundException(`Owner ${id} not found`);

    return owner;
  }

  async addCat(id: number, tx?: Sql): Promise<void> {
    if (!(await this.owners.addCat(id, tx))) throw new NotFoundException(`Owner ${id} not found`);
  }
}

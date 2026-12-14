import { Injectable, NotFoundException, inject } from 'bunavel';
import type { Owner } from '../generated/prisma/client';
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

  async addCat(id: number): Promise<void> {
    if (!(await this.owners.addCat(id))) throw new NotFoundException(`Owner ${id} not found`);
  }
}

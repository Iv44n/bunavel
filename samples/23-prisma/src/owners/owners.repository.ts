import { Injectable } from 'bunavel';
import { InjectPrisma } from 'bunavel/prisma';
import type { Owner, PrismaClient } from '../generated/prisma/client';

@Injectable()
export class OwnersRepository {
  // The transaction client inside a @Transactional() call, and the client everywhere else.
  @InjectPrisma() private readonly prisma!: PrismaClient;

  // async: a Prisma query is lazy and binds to the client it was read from when built, so each
  // method runs its query at once and callers get a plain promise.
  async create(name: string): Promise<Owner> {
    return this.prisma.owner.create({ data: { name } });
  }

  async findOne(id: number): Promise<Owner | null> {
    return this.prisma.owner.findUnique({ where: { id } });
  }

  // update() throws P2025 for a missing owner: a 404, through PrismaErrors.
  async addCat(id: number): Promise<Owner> {
    return this.prisma.owner.update({ where: { id }, data: { catCount: { increment: 1 } } });
  }
}

import { defineLoader } from 'bunavel/graphql';
import { InjectPrisma } from 'bunavel/prisma';
import type { PrismaClient } from '../generated/prisma/client';

export class OwnersRepository {
  // The transaction client inside @Transactional(), the client everywhere else.
  @InjectPrisma() private readonly prisma!: PrismaClient;

  /** One `where id in (...)` query per level of a GraphQL operation. */
  readonly byId = defineLoader(async (ids: number[]) => {
    const owners = await this.prisma.owner.findMany({ where: { id: { in: ids } } });

    return new Map(owners.map((owner) => [owner.id, owner]));
  });

  // async: a Prisma query is lazy and binds to the client it was read from when built, so each
  // method runs its query at once and callers get a plain promise.
  async findAll() {
    return this.prisma.owner.findMany({ orderBy: { id: 'asc' } });
  }

  async create(name: string) {
    return this.prisma.owner.create({ data: { name } });
  }

  async addCat(ownerId: number) {
    return this.prisma.owner.update({
      where: { id: ownerId },
      data: { catCount: { increment: 1 } },
    });
  }

  async removeCat(ownerId: number) {
    return this.prisma.owner.update({
      where: { id: ownerId },
      data: { catCount: { decrement: 1 } },
    });
  }
}

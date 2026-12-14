import { defineLoader } from 'bunavel/graphql';
import { InjectTransactionHost, type PrismaTransactionHost } from 'bunavel/prisma';
import type { PrismaClient } from '../generated/prisma/client';

export class OwnersRepository {
  // `host.tx` is the transaction client inside @Transactional(), the client everywhere else.
  @InjectTransactionHost() private readonly host!: PrismaTransactionHost<PrismaClient>;

  /** One `where id in (...)` query per level of a GraphQL operation. */
  readonly byId = defineLoader(async (ids: number[]) => {
    const owners = await this.host.tx.owner.findMany({ where: { id: { in: ids } } });

    return new Map(owners.map((owner) => [owner.id, owner]));
  });

  async findAll() {
    return this.host.tx.owner.findMany({ orderBy: { id: 'asc' } });
  }

  async create(name: string) {
    return this.host.tx.owner.create({ data: { name } });
  }

  async addCat(ownerId: number) {
    return this.host.tx.owner.update({
      where: { id: ownerId },
      data: { catCount: { increment: 1 } },
    });
  }

  async removeCat(ownerId: number) {
    return this.host.tx.owner.update({
      where: { id: ownerId },
      data: { catCount: { decrement: 1 } },
    });
  }
}

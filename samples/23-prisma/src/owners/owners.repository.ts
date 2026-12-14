import { Injectable } from 'bunavel';
import { InjectTransactionHost, PrismaTransactionHost } from 'bunavel/prisma';
import type { Owner, PrismaClient } from '../generated/prisma/client';

@Injectable()
export class OwnersRepository {
  // host.tx is the transaction client inside a transaction, and the client everywhere else.
  @InjectTransactionHost() private readonly host!: PrismaTransactionHost<PrismaClient>;

  async create(name: string): Promise<Owner> {
    return this.host.tx.owner.create({ data: { name } });
  }

  async findOne(id: number): Promise<Owner | null> {
    return this.host.tx.owner.findUnique({ where: { id } });
  }

  // updateMany() reports a count of 0 for a missing owner, where update() would throw P2025.
  async addCat(id: number): Promise<boolean> {
    const { count } = await this.host.tx.owner.updateMany({
      where: { id },
      data: { catCount: { increment: 1 } },
    });

    return count > 0;
  }
}

import { ConflictException, NotFoundException, inject } from 'bunavel';
import { defineLoader } from 'bunavel/graphql';
import { InjectTransactionHost, Transactional, type PrismaTransactionHost } from 'bunavel/prisma';
import type { PrismaClient } from '../generated/prisma/client';
import { OwnersRepository } from '../owners/owners.repository';
import type { CreateCat } from './dto/create-cat.input';

export class CatsService {
  @InjectTransactionHost() private readonly host!: PrismaTransactionHost<PrismaClient>;
  private readonly owners = inject(OwnersRepository);

  async findAll() {
    return this.host.tx.cat.findMany({ orderBy: { id: 'asc' } });
  }

  async findOne(id: number) {
    return this.host.tx.cat.findUnique({ where: { id } });
  }

  /** Every owner's cats in one query, grouped by owner id. */
  readonly byOwner = defineLoader(async (ownerIds: number[]) => {
    const cats = await this.host.tx.cat.findMany({
      where: { ownerId: { in: ownerIds } },
      orderBy: { id: 'asc' },
    });

    return ownerIds.map((ownerId) => cats.filter((cat) => cat.ownerId === ownerId));
  });

  async create(input: CreateCat) {
    return this.host.tx.cat.create({ data: input });
  }

  /**
   * Moves a cat to a new owner and keeps both owners' `catCount` right. Every `host.tx` below
   * runs in one Prisma transaction: if any step throws, all of them roll back.
   */
  @Transactional()
  async adopt(catId: number, ownerId: number) {
    const cat = await this.findOne(catId);

    if (!cat) throw new NotFoundException(`Cat ${catId} not found`);

    // Moves the cat only if it still has the owner read above. A concurrent adoption that got
    // there first changes nothing here, so no owner's count is decremented twice.
    const moved = await this.host.tx.cat.updateMany({
      where: { id: catId, ownerId: cat.ownerId },
      data: { ownerId },
    });

    if (moved.count !== 1) throw new ConflictException(`Cat ${catId} was just adopted`);

    if (cat.ownerId !== null) await this.owners.removeCat(cat.ownerId);

    // The new owner exists: the cat's foreign key (P2003 otherwise) was checked by the move above.
    await this.owners.addCat(ownerId);

    return { ...cat, ownerId };
  }
}

import { ConflictException, NotFoundException, inject } from 'bunavel';
import { defineLoader } from 'bunavel/graphql';
import { InjectPrisma, Transactional } from 'bunavel/prisma';
import type { PrismaClient } from '../generated/prisma/client';
import { OwnersRepository } from '../owners/owners.repository';
import type { CreateCat } from './dto/create-cat.input';

export class CatsService {
  // Inside @Transactional() the injected client runs in the transaction; elsewhere on the pool.
  @InjectPrisma() private readonly prisma!: PrismaClient;
  private readonly owners = inject(OwnersRepository);

  // async: a Prisma query is lazy and binds to the client it was read from when built, so each
  // method runs its query at once and callers get a plain promise.
  async findAll() {
    return this.prisma.cat.findMany({ orderBy: { id: 'asc' } });
  }

  async findOne(id: number) {
    return this.prisma.cat.findUnique({ where: { id } });
  }

  /** Every owner's cats in one query, grouped by owner id. */
  readonly byOwner = defineLoader(async (ownerIds: number[]) => {
    const cats = await this.prisma.cat.findMany({
      where: { ownerId: { in: ownerIds } },
      orderBy: { id: 'asc' },
    });

    return ownerIds.map((ownerId) => cats.filter((cat) => cat.ownerId === ownerId));
  });

  async create(input: CreateCat) {
    return this.prisma.cat.create({ data: input });
  }

  /**
   * Moves a cat to a new owner and keeps both owners' `catCount` right. Every query below runs in
   * one Prisma transaction, the owners repository's too: if any step throws, all of them roll back.
   */
  @Transactional()
  async adopt(catId: number, ownerId: number) {
    const cat = await this.findOne(catId);

    if (!cat) throw new NotFoundException(`Cat ${catId} not found`);

    // Moves the cat only if it still has the owner read above. A concurrent adoption that got
    // there first changes nothing here, so no owner's count is decremented twice.
    const moved = await this.prisma.cat.updateMany({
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

import { Injectable } from 'bunavel';
import { InjectTransactionHost, PrismaTransactionHost } from 'bunavel/prisma';
import type { Cat, PrismaClient } from '../generated/prisma/client';
import type { CreateCat, UpdateCat } from './dto/cat.dto';

@Injectable()
export class CatsRepository {
  @InjectTransactionHost() private readonly host!: PrismaTransactionHost<PrismaClient>;

  // async: Prisma's queries are lazy thenables (PrismaPromise), so return real promises here.
  async findAll(): Promise<Cat[]> {
    return this.host.tx.cat.findMany({ orderBy: { id: 'asc' } });
  }

  async findOne(id: number): Promise<Cat | null> {
    return this.host.tx.cat.findUnique({ where: { id } });
  }

  async create(input: CreateCat): Promise<Cat> {
    return this.host.tx.cat.create({ data: input });
  }

  // update()/delete() throw P2025 for a missing row; the *Many forms report a count instead, so
  // "not found" stays a plain return value the service turns into a 404.
  async update(id: number, input: UpdateCat): Promise<Cat | null> {
    const { count } = await this.host.tx.cat.updateMany({ where: { id }, data: input });

    return count > 0 ? this.findOne(id) : null;
  }

  async remove(id: number): Promise<boolean> {
    const { count } = await this.host.tx.cat.deleteMany({ where: { id } });

    return count > 0;
  }

  async setOwner(id: number, ownerId: number): Promise<Cat | null> {
    const { count } = await this.host.tx.cat.updateMany({ where: { id }, data: { ownerId } });

    return count > 0 ? this.findOne(id) : null;
  }
}

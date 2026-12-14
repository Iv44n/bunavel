import { Injectable } from 'bunavel';
import { InjectPrisma } from 'bunavel/prisma';
import type { Cat, PrismaClient } from '../generated/prisma/client';
import type { CreateCat, UpdateCat } from './dto/cat.dto';

@Injectable()
export class CatsRepository {
  // Inside a @Transactional() call the injected client runs in its transaction; elsewhere it
  // runs on the pool.
  @InjectPrisma() private readonly prisma!: PrismaClient;

  // async: a Prisma query is lazy and binds to the client it was read from when built, so each
  // method runs its query at once and callers get a plain promise.
  async findAll(): Promise<Cat[]> {
    return this.prisma.cat.findMany({ orderBy: { id: 'asc' } });
  }

  async findOne(id: number): Promise<Cat | null> {
    return this.prisma.cat.findUnique({ where: { id } });
  }

  async create(input: CreateCat): Promise<Cat> {
    return this.prisma.cat.create({ data: input });
  }

  // update() and delete() throw P2025 for a missing cat, which PrismaErrors answers with a 404.
  async update(id: number, input: UpdateCat): Promise<Cat> {
    return this.prisma.cat.update({ where: { id }, data: input });
  }

  async remove(id: number): Promise<void> {
    await this.prisma.cat.delete({ where: { id } });
  }

  async setOwner(id: number, ownerId: number): Promise<Cat> {
    return this.prisma.cat.update({ where: { id }, data: { ownerId } });
  }
}

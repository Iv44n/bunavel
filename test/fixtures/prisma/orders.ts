import {
  InjectPrisma,
  InjectTransactionHost,
  PrismaTransactionHost,
  Transactional,
} from 'bunavel/prisma';
import type { PrismaClient } from './client';

/** A service using the client through injection, the host and @Transactional(). */
export class Orders {
  @InjectPrisma() readonly prisma!: PrismaClient;
  @InjectTransactionHost() readonly host!: PrismaTransactionHost<PrismaClient>;

  add(id: number, item = `item ${id}`) {
    return this.host.tx.order.create({ data: { id, item } });
  }

  @Transactional()
  async place(id: number, fail = false) {
    await this.add(id);
    await this.reserve(id); // another method: joins through host.tx

    if (fail) throw new Error('payment declined');
  }

  async reserve(id: number) {
    await this.host.tx.order.update({ where: { id }, data: { item: `reserved ${id}` } });
  }

  @Transactional({ propagation: 'requiresNew' })
  async audit(id: number) {
    await this.add(id, 'audit');
  }

  @Transactional()
  async placeWithAudit(id: number) {
    await this.add(id);
    await this.audit(id + 1000); // its own transaction: commits even if this one rolls back
    throw new Error('rolled back');
  }

  async ids() {
    return (await this.prisma.order.findMany({ orderBy: { id: 'asc' } })).map((o) => o.id);
  }
}

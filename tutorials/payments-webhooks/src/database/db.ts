import { defineRelations } from 'drizzle-orm';
import type { BunSQLDatabase } from 'drizzle-orm/bun-sql/postgres';
import * as schema from './schema';

// Relations power `db.query.orders.findMany({ with: { items: true } })`.
export const relations = defineRelations(schema, (r) => ({
  orders: {
    items: r.many.orderItems({ from: r.orders.id, to: r.orderItems.orderId }),
  },
  orderItems: {
    order: r.one.orders({ from: r.orderItems.orderId, to: r.orders.id }),
  },
}));

/** The database's type, given once and used wherever it is injected. */
export type Db = BunSQLDatabase<typeof relations>;

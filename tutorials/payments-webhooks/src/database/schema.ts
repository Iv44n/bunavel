import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
// bunavel's jsonb() for Bun.sql: Drizzle 0.45's own sends JSON text, which Bun.sql encodes
// again, so Postgres would store a JSON string instead of the object.
import { jsonb } from 'bunavel/drizzle/pg';
import type { ShippingAddress } from '../orders/dto/order.dto';

// Money is stored as integer minor units (cents): never as floating point.

/** A `timestamptz` column, read as a Date. */
const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

/** A check that `column` holds one of `values`: the same list the column's type uses. */
const oneOf = (column: AnyPgColumn, values: readonly string[]) =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(', '))})`;

export const roles = ['customer', 'staff'] as const;

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: roles }).notNull().default('customer'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [check('users_role_check', oneOf(t.role, roles))],
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  (t) => [index('sessions_expires_at_idx').on(t.expiresAt)],
);

export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    sku: text('sku').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    priceCents: integer('price_cents').notNull(),
    stock: integer('stock').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('products_price_cents_check', sql`${t.priceCents} >= 0`),
    // The last line of defence against overselling: stock can never go below zero.
    check('products_stock_check', sql`${t.stock} >= 0`),
  ],
);

export const cartItems = pgTable(
  'cart_items',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.productId] }),
    check('cart_items_quantity_check', sql`${t.quantity} > 0`),
  ],
);

export const orderStatuses = ['awaiting_payment', 'paid', 'shipped', 'cancelled'] as const;

export const orders = pgTable(
  'orders',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    status: text('status', { enum: orderStatuses }).notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    shippingCents: integer('shipping_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    currency: text('currency').notNull(),
    shippingAddress: jsonb('shipping_address').$type<ShippingAddress>().notNull(),
    carrier: text('carrier'),
    trackingNumber: text('tracking_number'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    paidAt: timestamptz('paid_at'),
    shippedAt: timestamptz('shipped_at'),
    cancelledAt: timestamptz('cancelled_at'),
  },
  (t) => [
    check('orders_status_check', oneOf(t.status, orderStatuses)),
    index('orders_user_id_idx').on(t.userId),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id),
    name: text('name').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.productId] }),
    check('order_items_quantity_check', sql`${t.quantity} > 0`),
  ],
);

export const paymentStatuses = [
  'pending',
  'succeeded',
  'failed',
  'mismatch',
  'refund_due',
] as const;

/** One payment per order, created with the provider when the customer starts paying. */
export const payments = pgTable(
  'payments',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .unique()
      .references(() => orders.id),
    providerPaymentId: text('provider_payment_id').notNull().unique(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull(),
    status: text('status', { enum: paymentStatuses }).notNull().default('pending'),
    checkoutUrl: text('checkout_url').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [check('payments_status_check', oneOf(t.status, paymentStatuses))],
);

/** Every webhook that was processed, written in the same transaction as its effect. */
export const paymentEvents = pgTable('payment_events', {
  id: serial('id').primaryKey(),
  webhookId: text('webhook_id').notNull(),
  type: text('type').notNull(),
  providerPaymentId: text('provider_payment_id'),
  receivedAt: timestamptz('received_at').notNull().defaultNow(),
});

// Relations power `db.query.orders.findMany({ with: { items: true } })`.
export const ordersRelations = relations(orders, ({ many }) => ({ items: many(orderItems) }));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
}));

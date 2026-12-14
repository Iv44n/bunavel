import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core';

// Matches schema.sql, which creates these tables at boot.
export const owners = pgTable('owners', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  catCount: integer('cat_count').notNull().default(0),
});

export const cats = pgTable('cats', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  age: integer('age').notNull(),
  ownerId: integer('owner_id').references(() => owners.id),
});

export type Owner = typeof owners.$inferSelect;
export type Cat = typeof cats.$inferSelect;

import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  serial,
  text,
  time,
  timestamp,
} from 'drizzle-orm/pg-core';

// Instants are timestamptz (stored as UTC). Opening hours are wall-clock times in the
// resource's own IANA time zone.
const instant = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['customer', 'staff'] })
      .notNull()
      .default('customer'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [check('users_role_check', sql`${t.role} in ('customer', 'staff')`)],
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: instant('expires_at').notNull(),
  },
  (t) => [index('sessions_expires_at_idx').on(t.expiresAt)],
);

export const resources = pgTable(
  'resources',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    timeZone: text('time_zone').notNull(),
    opensAt: time('opens_at').notNull(),
    closesAt: time('closes_at').notNull(),
    slotMinutes: integer('slot_minutes').notNull(),
    active: boolean('active').notNull().default(true),
  },
  (t) => [
    check('resources_slot_minutes_check', sql`${t.slotMinutes} between 5 and 480`),
    check('resources_hours_check', sql`${t.closesAt} > ${t.opensAt}`),
  ],
);

/*
 * Two confirmed bookings of one resource must never overlap. drizzle-kit can't express that
 * exclusion constraint, so it lives in a custom migration
 * (drizzle/20261214171132_booking_no_overlap/migration.sql).
 */
export const bookings = pgTable(
  'bookings',
  {
    id: serial('id').primaryKey(),
    resourceId: integer('resource_id')
      .notNull()
      .references(() => resources.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    startsAt: instant('starts_at').notNull(),
    endsAt: instant('ends_at').notNull(),
    status: text('status', { enum: ['confirmed', 'cancelled'] })
      .notNull()
      .default('confirmed'),
    createdAt: instant('created_at').notNull().defaultNow(),
    cancelledAt: instant('cancelled_at'),
  },
  (t) => [
    check('bookings_status_check', sql`${t.status} in ('confirmed', 'cancelled')`),
    check('bookings_period_check', sql`${t.endsAt} > ${t.startsAt}`),
    index('bookings_user_id_idx').on(t.userId),
  ],
);

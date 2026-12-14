import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { and, asc, eq, gt, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../database/db';
import { bookings, resources, users } from '../database/schema';
import type { BookingRow } from './interfaces/booking.interface';

/**
 * Every method runs on the injected database: inside a `@Transactional()` method it is that
 * transaction, so the locks below are held until it commits.
 */
@Injectable()
export class BookingsRepository {
  @InjectDrizzle() private readonly db!: Db;

  /**
   * Locks the customer's row until the transaction ends, so one customer's bookings happen one
   * at a time and the limit below can't be passed by booking several slots at once.
   */
  async lockCustomer(userId: number): Promise<void> {
    await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('no key update');
  }

  /** The customer's confirmed bookings that haven't started yet. */
  async countUpcoming(userId: number): Promise<number> {
    return this.db.$count(
      bookings,
      and(
        eq(bookings.userId, userId),
        eq(bookings.status, 'confirmed'),
        gt(bookings.startsAt, sql`now()`),
      ),
    );
  }

  async insert(booking: {
    resourceId: number;
    userId: number;
    startsAt: Date;
    endsAt: Date;
  }): Promise<number> {
    const [row] = await this.db.insert(bookings).values(booking).returning({ id: bookings.id });

    return row!.id;
  }

  /** Reads a booking and locks its row (not its resource's) until the transaction ends. */
  async lock(id: number): Promise<BookingRow | undefined> {
    const [row] = await this.select().where(eq(bookings.id, id)).for('update', { of: bookings });

    return row;
  }

  async markCancelled(id: number): Promise<void> {
    await this.db
      .update(bookings)
      .set({ status: 'cancelled', cancelledAt: sql`now()` })
      .where(eq(bookings.id, id));
  }

  async findOne(id: number): Promise<BookingRow | undefined> {
    const [row] = await this.select().where(eq(bookings.id, id));

    return row;
  }

  /** Bookings by start time: one user's, or everyone's when `userId` is null. */
  async findMany(userId: number | null, resourceId: number | undefined): Promise<BookingRow[]> {
    const filters: SQL[] = [];

    if (userId !== null) filters.push(eq(bookings.userId, userId));

    if (resourceId !== undefined) filters.push(eq(bookings.resourceId, resourceId));

    return this.select()
      .where(and(...filters))
      .orderBy(asc(bookings.startsAt))
      .limit(100);
  }

  private select() {
    return this.db
      .select({
        id: bookings.id,
        resourceId: bookings.resourceId,
        resourceName: resources.name,
        timeZone: resources.timeZone,
        userId: bookings.userId,
        status: bookings.status,
        startsAt: bookings.startsAt,
        endsAt: bookings.endsAt,
        createdAt: bookings.createdAt,
        cancelledAt: bookings.cancelledAt,
      })
      .from(bookings)
      .innerJoin(resources, eq(resources.id, bookings.resourceId));
  }
}

import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { BookingRow } from './interfaces/booking.interface';

@Injectable()
export class BookingsRepository {
  private readonly sql = inject(Sql);

  /**
   * Locks the customer's row until the transaction ends, so one customer's bookings happen one
   * at a time and the limit below can't be passed by booking several slots at once.
   */
  async lockCustomer(db: Sql, userId: number): Promise<void> {
    await db`select id from users where id = ${userId} for no key update`;
  }

  /** The customer's confirmed bookings that haven't started yet. */
  async countUpcoming(db: Sql, userId: number): Promise<number> {
    const [row] = await db<{ n: number }[]>`
      select count(*)::int as n from bookings
      where user_id = ${userId} and status = 'confirmed' and starts_at > now()`;

    return row!.n;
  }

  async insert(
    db: Sql,
    booking: { resourceId: number; userId: number; startsAt: Date; endsAt: Date },
  ): Promise<number> {
    const [row] = await db<{ id: number }[]>`
      insert into bookings (resource_id, user_id, starts_at, ends_at)
      values (${booking.resourceId}, ${booking.userId}, ${booking.startsAt}, ${booking.endsAt})
      returning id`;

    return row!.id;
  }

  /** Reads a booking and locks its row until the transaction ends. */
  async lock(db: Sql, id: number): Promise<BookingRow | undefined> {
    const [row] = await db<BookingRow[]>`${this.select(db)} where b.id = ${id} for update of b`;

    return row;
  }

  async markCancelled(db: Sql, id: number): Promise<void> {
    await db`update bookings set status = 'cancelled', cancelled_at = now() where id = ${id}`;
  }

  async findOne(id: number): Promise<BookingRow | undefined> {
    const [row] = await this.sql<BookingRow[]>`${this.select(this.sql)} where b.id = ${id}`;

    return row;
  }

  /** Bookings by start time: one user's, or everyone's when `userId` is null. */
  findMany(userId: number | null, resourceId: number | undefined): Promise<BookingRow[]> {
    return this.sql<BookingRow[]>`
      ${this.select(this.sql)}
      where (${userId}::int is null or b.user_id = ${userId})
        and (${resourceId ?? null}::int is null or b.resource_id = ${resourceId ?? null})
      order by b.starts_at
      limit 100`;
  }

  private select(db: Sql) {
    return db`
      select b.id, b.resource_id as "resourceId", r.name as "resourceName",
             r.time_zone as "timeZone", b.user_id as "userId", b.status,
             b.starts_at as "startsAt", b.ends_at as "endsAt", b.created_at as "createdAt",
             b.cancelled_at as "cancelledAt"
      from bookings b join resources r on r.id = b.resource_id`;
  }
}

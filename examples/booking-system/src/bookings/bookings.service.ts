import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
  inject,
} from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { User } from '../accounts/interfaces/user.interface';
import { bookingRules } from '../common/booking-rules';
import { localDate, localIso } from '../common/time';
import { ResourcesRepository } from '../resources/resources.repository';
import { BookingsRepository } from './bookings.repository';
import type { Booking, BookingRow } from './interfaces/booking.interface';

@Injectable()
export class BookingsService {
  private readonly sql = inject(Sql);
  private readonly bookings = inject(BookingsRepository);
  private readonly resources = inject(ResourcesRepository);
  private readonly rules = bookingRules();

  /**
   * Books the slot that starts at `startsAt`. The customer's row is locked first, then the
   * resource's, so two requests for the same resource run one after the other: the second one
   * sees the first one's booking and gets a 409. The exclusion constraint backs this up.
   */
  async book(user: User, resourceId: number, startsAt: string): Promise<Booking> {
    const at = new Date(startsAt);

    const { horizonDays, maxUpcomingPerCustomer } = this.rules;

    if (at.getTime() > Date.now() + horizonDays * 24 * 60 * 60 * 1000) {
      throw new UnprocessableEntityException(`Bookings open ${horizonDays} days ahead`);
    }

    const id = await this.sql.begin(async (tx) => {
      await this.bookings.lockCustomer(tx, user.id);

      // Staff (booking for someone at the desk, say) aren't limited.
      if (
        user.role !== 'staff' &&
        (await this.bookings.countUpcoming(tx, user.id)) >= maxUpcomingPerCustomer
      ) {
        throw new UnprocessableEntityException(
          `You can hold at most ${maxUpcomingPerCustomer} upcoming bookings`,
        );
      }

      const resource = await this.resources.lock(tx, resourceId);

      if (!resource?.active) throw new NotFoundException(`Resource ${resourceId} not found`);

      // The slots of the day `at` falls on, in the resource's own time zone.
      const day = localDate(at, resource.timeZone);
      const slot = (await this.resources.slots(resourceId, day, horizonDays, tx)).find(
        (s) => s.startsAt.getTime() === at.getTime(),
      );

      if (!slot) {
        throw new UnprocessableEntityException(
          `${localIso(at, resource.timeZone)} is not the start of a future slot`,
        );
      }

      if (!slot.free) throw new ConflictException('That slot is already booked');

      return this.bookings.insert(tx, {
        resourceId,
        userId: user.id,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
      });
    });

    return toBooking((await this.bookings.findOne(id))!);
  }

  /** Staff see every booking; customers only their own. */
  async findAll(user: User, resourceId: number | undefined): Promise<Booking[]> {
    const rows = await this.bookings.findMany(user.role === 'staff' ? null : user.id, resourceId);

    return rows.map(toBooking);
  }

  async findOne(user: User, id: number): Promise<Booking> {
    const row = await this.bookings.findOne(id);

    if (!row || (user.role !== 'staff' && row.userId !== user.id)) {
      throw new NotFoundException(`Booking ${id} not found`);
    }

    return toBooking(row);
  }

  /** The customer, or staff, cancels a booking that hasn't started. Its slot is free again. */
  async cancel(user: User, id: number): Promise<Booking> {
    await this.sql.begin(async (tx) => {
      const row = await this.bookings.lock(tx, id);

      if (!row || (user.role !== 'staff' && row.userId !== user.id)) {
        throw new NotFoundException(`Booking ${id} not found`);
      }

      if (row.status === 'cancelled') throw new ConflictException('Booking is already cancelled');

      if (row.startsAt.getTime() <= Date.now()) {
        throw new ConflictException('Booking has already started');
      }

      await this.bookings.markCancelled(tx, id);
    });

    return toBooking((await this.bookings.findOne(id))!);
  }
}

function toBooking(row: BookingRow): Booking {
  return {
    ...row,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    localStartsAt: localIso(row.startsAt, row.timeZone),
    localEndsAt: localIso(row.endsAt, row.timeZone),
  };
}

import { Injectable } from 'bunavel';
import type { CreateBookingDto } from './dto/create-booking.dto';
import type { Booking } from './interfaces/booking.interface';

const DAY = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 10;

@Injectable()
export class BookingsService {
  private readonly bookings = new Map<number, Booking>();
  private nextId = 1;

  create(input: CreateBookingDto): Booking {
    const nights = Math.round((input.checkOut.getTime() - input.checkIn.getTime()) / DAY);
    const booking = { id: this.nextId++, nights, ...input };

    this.bookings.set(booking.id, booking);

    return booking;
  }

  list(room: Booking['room'] | undefined, page: number): Booking[] {
    return [...this.bookings.values()]
      .filter((booking) => !room || booking.room === room)
      .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  }

  findOne(id: number): Booking | undefined {
    return this.bookings.get(id);
  }
}

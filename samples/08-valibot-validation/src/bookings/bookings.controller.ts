import { Controller, Get, NotFoundException, Post, inject, type Ctx } from 'bunavel';
import { BookingParams, ListBookingsQuery } from './dto/booking-query.dto';
import { CreateBookingDto } from './dto/create-booking.dto';
import { BookingsService } from './bookings.service';
import type { Booking } from './interfaces/booking.interface';

const day = (date: Date) => date.toISOString().slice(0, 10);
const toJson = (booking: Booking) => ({
  ...booking,
  checkIn: day(booking.checkIn),
  checkOut: day(booking.checkOut),
});

@Controller('bookings')
export class BookingsController {
  private readonly bookings = inject(BookingsService);

  // valibot schemas are Standard Schemas: they go in the same options and Ctx as any other.
  @Post('/', { body: CreateBookingDto })
  create(ctx: Ctx<'/', { body: typeof CreateBookingDto }>) {
    const booking = this.bookings.create(ctx.body); // checkIn/checkOut are Dates here

    ctx.status(201);

    return toJson(booking);
  }

  @Get('/', { query: ListBookingsQuery })
  list(ctx: Ctx<'/', { query: typeof ListBookingsQuery }>) {
    // page is a number (default 1), room a 'standard' | 'suite' | undefined.
    return this.bookings.list(ctx.query.room, ctx.query.page).map(toJson);
  }

  @Get('/:id', { params: BookingParams })
  findOne(ctx: Ctx<'/:id', { params: typeof BookingParams }>) {
    const booking = this.bookings.findOne(ctx.params.id);

    if (!booking) throw new NotFoundException(`Booking ${ctx.params.id} not found`);

    // The union narrows on `channel`, as with any discriminated union.
    const reach =
      booking.contact.channel === 'email' ? booking.contact.email : booking.contact.phone;

    return { ...toJson(booking), reach };
  }
}

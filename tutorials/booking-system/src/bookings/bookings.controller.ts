import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { currentUser } from '../accounts/current-user';
import { BookingsService } from './bookings.service';
import { BookingIdParams, CreateBookingDto, ListBookingsQuery } from './dto/booking.dto';

@Controller('/bookings')
export class BookingsController {
  private readonly bookings = inject(BookingsService);

  @Post('/', { body: CreateBookingDto })
  book(ctx: Ctx<'/', { body: typeof CreateBookingDto }>) {
    ctx.status(201);

    return this.bookings.book(currentUser(ctx), ctx.body.resourceId, ctx.body.startsAt);
  }

  @Get('/', { query: ListBookingsQuery })
  findAll(ctx: Ctx<'/', { query: typeof ListBookingsQuery }>) {
    return this.bookings.findAll(currentUser(ctx), ctx.query.resourceId);
  }

  @Get('/:id', { params: BookingIdParams })
  findOne(ctx: Ctx<'/:id', { params: typeof BookingIdParams }>) {
    return this.bookings.findOne(currentUser(ctx), ctx.params.id);
  }

  @Post('/:id/cancel', { params: BookingIdParams })
  cancel(ctx: Ctx<'/:id/cancel', { params: typeof BookingIdParams }>) {
    return this.bookings.cancel(currentUser(ctx), ctx.params.id);
  }
}

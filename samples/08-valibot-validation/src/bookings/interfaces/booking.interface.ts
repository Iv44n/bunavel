import type { CreateBookingDto } from '../dto/create-booking.dto';

export type Booking = CreateBookingDto & { id: number; nights: number };

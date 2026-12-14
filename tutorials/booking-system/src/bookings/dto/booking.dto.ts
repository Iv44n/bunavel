import { z } from 'zod';

export const CreateBookingDto = z.object({
  resourceId: z.number().int().positive(),
  // An instant with its offset ("2027-03-28T09:00:00+02:00" or "...07:00:00Z"). A bare local
  // time is refused: the server would have to guess which time zone it meant.
  startsAt: z.iso.datetime({ offset: true }),
});

export const ListBookingsQuery = z.object({
  resourceId: z.coerce.number().int().positive().optional(),
});

export const BookingIdParams = z.object({ id: z.coerce.number().int().positive() });

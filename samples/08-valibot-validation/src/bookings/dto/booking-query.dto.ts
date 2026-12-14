import * as v from 'valibot';

// Query values and params arrive as strings: convert, then check.
const PositiveInt = v.pipe(v.string(), v.toNumber(), v.integer(), v.minValue(1));

export const ListBookingsQuery = v.object({
  room: v.optional(v.picklist(['standard', 'suite'])),
  page: v.optional(PositiveInt, '1'),
});

export const BookingParams = v.object({ id: PositiveInt });

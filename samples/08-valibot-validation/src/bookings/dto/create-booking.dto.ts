import * as v from 'valibot';

// Each contact channel has its own shape; `channel` picks it.
const Contact = v.variant('channel', [
  v.object({
    channel: v.literal('email'),
    email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email('Enter a valid email address')),
  }),
  v.object({
    channel: v.literal('sms'),
    phone: v.pipe(v.string(), v.regex(/^\+\d{8,15}$/, 'Phone must look like +4915112345678')),
  }),
]);

const IsoDay = v.pipe(v.string(), v.isoDate('Use a YYYY-MM-DD date'), v.toDate());

export const CreateBookingDto = v.pipe(
  v.object({
    guest: v.pipe(v.string(), v.trim(), v.minLength(2, 'Guest name must be at least 2 characters')),
    guests: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(6, 'At most 6 guests')),
    room: v.optional(v.picklist(['standard', 'suite']), 'standard'),
    checkIn: IsoDay,
    checkOut: IsoDay,
    contact: Contact,
  }),
  // A rule across fields, reported on checkOut. Runs only when both dates are valid.
  v.forward(
    v.partialCheck(
      [['checkIn'], ['checkOut']],
      (booking) => booking.checkOut > booking.checkIn,
      'Check-out must be after check-in',
    ),
    ['checkOut'],
  ),
);

export type CreateBookingDto = v.InferOutput<typeof CreateBookingDto>;

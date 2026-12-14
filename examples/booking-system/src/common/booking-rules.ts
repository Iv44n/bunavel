export interface BookingRules {
  /** How far ahead slots are shown and can be booked. */
  horizonDays: number;
  /** Upcoming confirmed bookings one customer may hold at once (staff aren't limited). */
  maxUpcomingPerCustomer: number;
}

function count(value: string | undefined, fallback: number, name: string): number {
  const n = Number(value ?? fallback);

  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive whole number`);

  return n;
}

/** BOOKING_HORIZON_DAYS (default 180) and BOOKING_LIMIT (default 5) from the environment. */
export function bookingRules(env: Record<string, string | undefined> = process.env): BookingRules {
  return {
    horizonDays: count(env.BOOKING_HORIZON_DAYS, 180, 'BOOKING_HORIZON_DAYS'),
    maxUpcomingPerCustomer: count(env.BOOKING_LIMIT, 5, 'BOOKING_LIMIT'),
  };
}

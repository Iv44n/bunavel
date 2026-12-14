export type BookingStatus = 'confirmed' | 'cancelled';

/** A booking as stored, with its resource's name and time zone. */
export interface BookingRow {
  id: number;
  resourceId: number;
  resourceName: string;
  timeZone: string;
  userId: number;
  status: BookingStatus;
  startsAt: Date;
  endsAt: Date;
  createdAt: Date;
  cancelledAt: Date | null;
}

/** A booking as the API shows it: UTC instants and the same times in the resource's zone. */
export interface Booking extends Omit<BookingRow, 'startsAt' | 'endsAt'> {
  startsAt: string;
  endsAt: string;
  localStartsAt: string;
  localEndsAt: string;
}

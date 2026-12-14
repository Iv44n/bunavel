import { z } from 'zod';
import { isTimeZone } from '../../common/time';

/** A wall-clock time, `HH:MM`, in the resource's time zone. */
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time as HH:MM');

const fields = {
  name: z.string().min(1).max(200),
  // Always an IANA name ("Europe/Berlin"), never a fixed offset: offsets change with DST.
  timeZone: z.string().refine(isTimeZone, 'An IANA time zone, such as Europe/Berlin'),
  opensAt: clock,
  closesAt: clock,
  slotMinutes: z.number().int().min(5).max(480),
};

// Zero-padded HH:MM strings compare correctly as text.
const hoursInOrder = (r: { opensAt?: string; closesAt?: string }) =>
  !r.opensAt || !r.closesAt || r.closesAt > r.opensAt;

export const CreateResourceDto = z
  .object(fields)
  .refine(hoursInOrder, { message: 'closesAt must be after opensAt', path: ['closesAt'] });

export const UpdateResourceDto = z
  .object({ ...fields, active: z.boolean() })
  .partial()
  .refine(hoursInOrder, { message: 'closesAt must be after opensAt', path: ['closesAt'] });

export const ResourceIdParams = z.object({ id: z.coerce.number().int().positive() });

/** A calendar date in the resource's time zone. */
export const SlotsQuery = z.object({ date: z.iso.date() });

export type CreateResource = z.output<typeof CreateResourceDto>;
export type UpdateResource = z.output<typeof UpdateResourceDto>;

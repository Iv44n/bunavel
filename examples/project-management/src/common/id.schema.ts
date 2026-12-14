import { z } from 'zod';

/** A database id from a path, a query or a body: a positive int4, so no id overflows the column. */
export const Id = z.coerce.number().int().positive().max(2_147_483_647);

export const IdParams = z.object({ id: Id });

/** Keyset pagination: the rows after the id `after`, `limit` at a time. */
export const PageQuery = z.object({
  after: Id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type Page = z.output<typeof PageQuery>;

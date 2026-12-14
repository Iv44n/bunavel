import { z } from 'zod';

/** A database id sent as a GraphQL `ID`: digits only, turned into a number. */
export const IdSchema = z
  .string()
  .regex(/^\d{1,9}$/, 'Not a valid id')
  .transform(Number);

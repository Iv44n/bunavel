import { z } from 'zod';

/** A MongoDB ObjectId as 24 hex characters, either case. */
export const ObjectIdString = z.string().regex(/^[0-9a-f]{24}$/i, 'Expected an ObjectId');

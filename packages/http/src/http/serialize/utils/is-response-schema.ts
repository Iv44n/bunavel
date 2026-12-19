import type { StandardSchemaV1 } from '@bunavel/core';
import type { ResponseSchema } from '../interfaces/response-schemas.interface';

/** One Standard Schema, rather than a map of them by status. */
export const isResponseSchema = (spec: ResponseSchema): spec is StandardSchemaV1 =>
  typeof (spec as Partial<StandardSchemaV1>)['~standard'] === 'object';

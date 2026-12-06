import type { StandardSchemaV1 } from '@bunavel/core';
import type { StandardJSONSchemaV1 } from '../interfaces/standard-json-schema.interface';
import { isRecord } from './is-record.util';

/** Has a Standard Schema or Standard JSON Schema `~standard` property. */
export function isStandard(value: unknown): value is StandardSchemaV1 | StandardJSONSchemaV1 {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    isRecord((value as { '~standard'?: unknown })['~standard'])
  );
}

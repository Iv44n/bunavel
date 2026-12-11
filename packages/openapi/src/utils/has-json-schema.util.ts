import type { StandardJSONSchemaV1 } from '../interfaces/standard-json-schema.interface';
import { isRecord } from './is-record.util';
import { isStandard } from './is-standard.util';

/** Implements Standard JSON Schema (`~standard.jsonSchema.input/output`). */
export function hasJsonSchema(value: unknown): value is StandardJSONSchemaV1 {
  if (!isStandard(value)) return false;

  const converter = (value['~standard'] as { jsonSchema?: unknown }).jsonSchema;

  return (
    isRecord(converter) &&
    typeof converter.input === 'function' &&
    typeof converter.output === 'function'
  );
}

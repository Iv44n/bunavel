import type { StandardSchemaV1 } from '@bunavel/core';

export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;

  const std = (value as { '~standard'?: { validate?: unknown } })['~standard'];

  return typeof std === 'object' && std !== null && typeof std.validate === 'function';
}

import { IDENTIFIER } from '../store-kit.constants';

/**
 * The parts of a table name (`name`, or `schema.name` when `maxParts` is 2), each an identifier of
 * at most `maxLength` characters; undefined when it isn't one, so the store words the error.
 */
export function splitTableName(
  name: unknown,
  maxParts: number,
  maxLength = Number.POSITIVE_INFINITY,
): string[] | undefined {
  const parts = typeof name === 'string' ? name.split('.') : [];

  if (parts.length < 1 || parts.length > maxParts) return undefined;

  return parts.every((p) => IDENTIFIER.test(p) && p.length <= maxLength) ? parts : undefined;
}

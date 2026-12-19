import { errnoOf } from './errno-of';

/**
 * MySQL's duplicate index (1061) and duplicate column (1060). MySQL commits DDL at once, so a
 * migration cut short leaves these behind, and running it again meets them.
 */
export function isDuplicateSchemaObject(error: unknown): boolean {
  const errno = errnoOf(error);

  return errno === 1061 || errno === 1060;
}

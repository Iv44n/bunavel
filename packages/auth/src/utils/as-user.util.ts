import type { User } from '@bunavel/http';
import { isThenable } from './is-thenable.util';

/** Only plain objects count as users: false, '', 0, null, undefined and arrays (e.g. empty query rows) are anonymous. */
export function asUser(value: unknown): User | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isThenable(value)
    ? (value as User)
    : undefined;
}

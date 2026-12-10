import type { HttpMethod } from '../../interfaces/http-method.interface';

/**
 * A route left out of the global prefix: a path pattern (`'health'`, `'webhooks/*'`,
 * `'users/:id'`) or one limited to a method. Patterns are matched against the route's path
 * without the prefix and the version segment (a RouterModule path included).
 */
export type GlobalPrefixExclude = string | { path: string; method?: HttpMethod };

export interface GlobalPrefixOptions {
  /** Routes served without the prefix. */
  exclude?: GlobalPrefixExclude[];
}

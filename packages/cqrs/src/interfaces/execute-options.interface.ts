import type { RequestScope } from '@bunavel/core';

export interface ExecuteOptions {
  /**
   * Resolve request-scoped handlers in this scope (shared with whoever else uses it,
   * and not ended by the bus). Without it, each dispatch to a request-scoped handler
   * gets a new scope, ended (`onRequestDestroy`) once the handler settles.
   */
  scope?: RequestScope;
}

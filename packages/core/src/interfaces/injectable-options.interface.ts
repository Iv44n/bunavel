import type { Scope } from '../core.constants';

export interface InjectableOptions {
  /** `Scope.REQUEST`: one instance per request; `Scope.TRANSIENT`: one per injection. */
  scope?: Scope;
}

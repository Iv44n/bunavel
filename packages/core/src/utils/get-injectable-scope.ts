import { INJECTABLE, type Scope } from '../core.constants';
import type { InjectableOptions } from '../interfaces/injectable-options.interface';
import { readMeta } from './read-meta';

/** The scope declared with `@Injectable({ scope })`, if any. */
export function getInjectableScope(target: Function): Scope | undefined {
  return readMeta<InjectableOptions>(target, INJECTABLE)?.scope;
}

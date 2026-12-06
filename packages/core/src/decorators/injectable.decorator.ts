import { INJECTABLE } from '../core.constants';
import type { Class } from '../core.types';
import type { InjectableOptions } from '../interfaces/injectable-options.interface';

/**
 * Optional marker; any class can be a provider since deps come from `inject()`. Pass
 * `{ scope }` to change its lifetime (also works on controllers, guards and gateways).
 */
export function Injectable(options: InjectableOptions = {}) {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[INJECTABLE] = options;
  };
}

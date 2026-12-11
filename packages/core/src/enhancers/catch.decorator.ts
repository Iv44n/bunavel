import type { Class } from '../core.types';
import { readMeta } from '../utils/read-meta';
import { CATCH } from './enhancers.constants';

/** Mark an exception filter with the error types it handles (none = catch all). */
export function Catch(...types: Class<Error>[]) {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[CATCH] = types;
  };
}

export function getCatchTypes(target: Function): Class<Error>[] {
  // Copied into an array of our own: metadata is read back without a shape the compiler trusts.
  const types: Class<Error>[] = [];

  for (const t of readMeta<Class<Error>[]>(target, CATCH) ?? []) types.push(t);

  return types;
}

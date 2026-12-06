import type { Class } from '@bunavel/core';
import { readMeta } from '@bunavel/core/internal';
import { CATCH } from '../http.constants';

/** Mark an exception filter with the error types it handles (none = catch all). */
export function Catch(...types: Class<Error>[]) {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[CATCH] = types;
  };
}

export function getCatchTypes(target: Function): Class<Error>[] {
  return readMeta<Class<Error>[]>(target, CATCH) ?? [];
}

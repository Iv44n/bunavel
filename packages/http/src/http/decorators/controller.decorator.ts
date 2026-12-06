import type { Class } from '@bunavel/core';
import { readMeta } from '@bunavel/core/internal';
import { CONTROLLER } from '../http.constants';

export function Controller(prefix = '') {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[CONTROLLER] = prefix;
  };
}

export function getControllerPrefix(target: Class): string | undefined {
  return readMeta<string>(target, CONTROLLER);
}

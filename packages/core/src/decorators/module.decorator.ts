import { MODULE } from '../core.constants';
import type { Class } from '../core.types';
import type { ModuleOptions } from '../interfaces/module-options.interface';

export function Module(options: ModuleOptions) {
  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[MODULE] = options;
  };
}

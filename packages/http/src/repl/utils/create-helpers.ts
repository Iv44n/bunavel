import type { Class, DynamicModule, RequestScope, Token } from '@bunavel/core';
import type { StandaloneApplicationContext } from '../../application/standalone-context';
import type { GetOptions } from '../../interfaces/application-context-options.interface';
import type { ReplModulesOptions } from '../interfaces/repl-modules-options.interface';
import { HELP_TEXT } from '../repl.constants';
import { listMethods } from './list-methods';
import { listModules } from './list-modules';

/**
 * The REPL's global helpers over a booted context. get(), resolve() and select() are the
 * context's own lookups; modules() and methods() list what there is to call.
 */
export function createHelpers(
  app: StandaloneApplicationContext,
  root: Class | DynamicModule,
  write: (text: string) => void,
): Record<string, unknown> {
  return {
    app,
    get: <T>(token: Token<T>, options?: GetOptions): T => app.get(token, options),
    resolve: <T>(token: Token<T>, scope?: RequestScope, options?: GetOptions): T =>
      app.resolve(token, scope, options),
    select: (module: Class | DynamicModule) => app.select(module),
    modules: (options?: ReplModulesOptions) =>
      listModules(app.select(root).moduleRef.container.modules, options?.internal === true),
    methods: (target: unknown) => listMethods(target),
    help: (): void => write(HELP_TEXT),
  };
}

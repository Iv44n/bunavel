import type { Class } from '@bunavel/core';
import { readMeta } from '@bunavel/core/internal';
import { CONTROLLER } from '../http.constants';
import type { VersionValue } from '../routing/interfaces/versioning-options.interface';
import { VERSION } from '../routing/routing.constants';
import { checkVersionValue } from '../routing/utils/check-version';

export interface ControllerOptions {
  /** Path prefix of every route in the controller. */
  path?: string;
  /** The API version(s) of every route in the controller (see app.enableVersioning()). */
  version?: VersionValue;
}

/**
 * A class whose methods are routes: `@Controller('users')`, or with options,
 * `@Controller({ path: 'users', version: '2' })`.
 */
export function Controller(prefixOrOptions: string | ControllerOptions = '') {
  const options = typeof prefixOrOptions === 'string' ? { path: prefixOrOptions } : prefixOrOptions;

  if (options.version !== undefined) checkVersionValue(options.version, '@Controller()');

  return (_target: Class, ctx: ClassDecoratorContext) => {
    ctx.metadata[CONTROLLER] = options.path ?? '';

    // A class-level @Version() (applied before this decorator when written below it) wins.
    if (options.version !== undefined && !Object.hasOwn(ctx.metadata, VERSION))
      ctx.metadata[VERSION] = options.version;
  };
}

export function getControllerPrefix(target: Class): string | undefined {
  return readMeta<string>(target, CONTROLLER);
}

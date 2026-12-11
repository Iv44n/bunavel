import type { Class } from '@bunavel/core';
import { readMeta } from '@bunavel/core/internal';
import type { VersionValue } from '../interfaces/versioning-options.interface';
import { METHOD_VERSIONS, VERSION } from '../routing.constants';
import { checkVersionValue } from '../utils/check-version';

/**
 * The API version(s) a controller's routes, or one route, answer (see
 * app.enableVersioning()). On a method it overrides the class's version.
 *
 *   @Version('2') @Controller('users') class UsersV2Controller {}
 *   @Get(':id') @Version(['1', '2']) find(ctx) {}
 *   @Get('health') @Version(VERSION_NEUTRAL) health() {}
 */
export function Version(version: VersionValue) {
  checkVersionValue(version, '@Version()');

  return (_target: unknown, ctx: ClassDecoratorContext | ClassMethodDecoratorContext): void => {
    if (ctx.kind === 'class') {
      ctx.metadata[VERSION] = version;

      return;
    }

    if (!Object.hasOwn(ctx.metadata, METHOD_VERSIONS)) {
      const inherited = ctx.metadata[METHOD_VERSIONS] as Map<string | symbol, VersionValue>;

      ctx.metadata[METHOD_VERSIONS] = new Map(inherited);
    }

    (ctx.metadata[METHOD_VERSIONS] as Map<string | symbol, VersionValue>).set(ctx.name, version);
  };
}

/** The version a controller declares (@Version() on the class or `@Controller({ version })`). */
export function getControllerVersion(target: Class): VersionValue | undefined {
  return readMeta<VersionValue>(target, VERSION);
}

/** The version one route declares with @Version() on its method. */
export function getRouteVersion(target: Class, key: string | symbol): VersionValue | undefined {
  return readMeta<Map<string | symbol, VersionValue>>(target, METHOD_VERSIONS)?.get(key);
}

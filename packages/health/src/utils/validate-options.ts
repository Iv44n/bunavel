import { trimChar } from '@bunavel/core/internal';
import { DEFAULT_PATH } from '../health.constants';
import type { HealthCheck } from '../health.types';
import type { HealthModuleOptions } from '../interfaces/health-module-options.interface';
import { checkName, checkTimeout } from './define-indicator';

/** @internal Throws when two indicator objects share a name (functions are checked after they run). */
export function uniqueNames(checks: HealthCheck[]): void {
  const seen = new Set<string>();

  for (const c of checks) {
    if (typeof c === 'function') continue;

    if (seen.has(c.name))
      throw new Error(`HealthCheckService.check(): two checks are named "${c.name}"`);

    seen.add(c.name);
  }
}

/** @internal The endpoints' prefix without a trailing slash, or null for none. */
export function healthPrefix(options: HealthModuleOptions): string | null {
  return options.path === null ? null : trimChar(options.path ?? DEFAULT_PATH, '/', 'end');
}

/** @internal Fails `forRoot()` at boot on a bad option. */
export function validateOptions(options: HealthModuleOptions): void {
  const where = 'HealthModule.forRoot()';

  if (options.path !== undefined && options.path !== null) {
    if (typeof options.path !== 'string' || !options.path.startsWith('/'))
      throw new Error(`${where}: path must start with "/", got ${String(options.path)}`);
  }

  if (options.timeout !== undefined) checkTimeout(where, options.timeout);

  if (options.cacheTtl !== undefined && options.cacheTtl !== 0)
    checkTimeout(`${where} cacheTtl`, options.cacheTtl);

  if (options.staleAfter !== undefined) checkTimeout(`${where} staleAfter`, options.staleAfter);

  if (options.shutdownDelay !== undefined && options.shutdownDelay !== 0)
    checkTimeout(`${where} shutdownDelay`, options.shutdownDelay);

  if (options.checks !== undefined && !Array.isArray(options.checks))
    throw new Error(`${where}: checks must be an array`);

  for (const c of options.checks ?? []) if (typeof c !== 'function') checkName(where, c.name);

  uniqueNames(options.checks ?? []);
}

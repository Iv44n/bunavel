import type { DrizzleModuleOptions } from '../interfaces/drizzle-module-options.interface';

const KNOWN = new Set<string>([
  'name',
  'drizzle',
  'connection',
  'client',
  'sql',
  'db',
  'schema',
  'relations',
  'logger',
  'casing',
  'config',
  'autoCloseConnection',
  'closeTimeout',
  'verifyConnection',
  'acquireTimeout',
]);
const SOURCES = ['connection', 'client', 'sql', 'db'] as const;

/** Throws for options that can't work, naming the database. Returns them unchanged. */
export function validateOptions<T extends DrizzleModuleOptions>(options: T, where: string): T {
  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${where}: options must be an object`);

  const unknown = Object.keys(options).filter((k) => !KNOWN.has(k));

  if (unknown.length > 0)
    throw new TypeError(
      `${where}: unknown option${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}` +
        ' (other drizzle() options go in `config`)',
    );

  const given = SOURCES.filter((k) => options[k] !== undefined);

  if (given.length !== 1)
    throw new TypeError(
      `${where}: give exactly one of connection, client, sql or db` +
        (given.length ? ` (got ${given.join(' and ')})` : ''),
    );

  if (options.sql !== undefined && options.autoCloseConnection)
    throw new TypeError(
      `${where}: autoCloseConnection can't be used with sql: SqlModule closes its own connections`,
    );

  if (options.db !== undefined && options.drizzle !== undefined)
    throw new TypeError(`${where}: drizzle is not used with db (the database is already built)`);

  if (options.drizzle !== undefined && typeof options.drizzle !== 'function')
    throw new TypeError(`${where}: drizzle must be the driver's drizzle() function`);

  const t = options.closeTimeout;

  if (t !== undefined && (typeof t !== 'number' || !(t >= 0)))
    throw new TypeError(`${where}: closeTimeout must be a number of seconds >= 0`);

  const a = options.acquireTimeout;

  if (a !== undefined && (typeof a !== 'number' || !(a > 0) || a > 2 ** 31 - 1))
    throw new TypeError(`${where}: acquireTimeout must be a number of ms from 1 to 2^31-1`);

  return options;
}

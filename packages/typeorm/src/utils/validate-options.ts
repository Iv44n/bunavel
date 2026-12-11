import type { TypeOrmFactoryOptions } from '../interfaces/typeorm-async-options.interface';

/** Throws for options that can't work, naming the data source. Returns them unchanged. */
export function validateOptions<T extends TypeOrmFactoryOptions>(options: T, where: string): T {
  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${where}: options must be an object`);

  if (typeof options.type !== 'string')
    throw new TypeError(`${where}: type is required ('postgres', 'better-sqlite3'...)`);

  const attempts = options.retryAttempts;

  if (attempts !== undefined && (!Number.isInteger(attempts) || attempts < 0))
    throw new TypeError(`${where}: retryAttempts must be an integer >= 0`);

  const delay = options.retryDelay;

  if (delay !== undefined && (typeof delay !== 'number' || !(delay >= 0)))
    throw new TypeError(`${where}: retryDelay must be a number of ms >= 0`);

  const acquire = options.acquireTimeout;

  if (acquire !== undefined && (typeof acquire !== 'number' || !(acquire > 0)))
    throw new TypeError(
      `${where}: acquireTimeout must be a number of ms > 0 (Infinity for no limit)`,
    );

  return options;
}

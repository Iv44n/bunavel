import type { MongooseFactoryOptions } from '../interfaces/mongoose-module-options.interface';

/** Throws for options that can't work, naming the connection. Returns them unchanged. */
export function validateOptions<T extends MongooseFactoryOptions>(options: T, where: string): T {
  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${where}: options must be an object`);

  if (typeof options.uri !== 'string' || options.uri === '')
    throw new TypeError(`${where}: uri must be a MongoDB connection string`);

  const attempts = options.retryAttempts;

  if (attempts !== undefined && (!Number.isInteger(attempts) || attempts < 0))
    throw new TypeError(`${where}: retryAttempts must be an integer >= 0`);

  const delay = options.retryDelay;

  if (delay !== undefined && (typeof delay !== 'number' || !(delay >= 0)))
    throw new TypeError(`${where}: retryDelay must be a number of ms >= 0`);

  return options;
}

import type { PrismaModuleOptions } from '../interfaces/prisma-module-options.interface';

const KNOWN = new Set<string>([
  'name',
  'client',
  'options',
  'connection',
  'sql',
  'schema',
  'autoDisconnect',
  'verifyConnection',
]);

/** Whether `client` is a generated `PrismaClient` class rather than a client. */
export function isClientClass(client: unknown): client is new (options: unknown) => unknown {
  return typeof client === 'function';
}

/** Throws for options that can't work, naming the client. Returns them unchanged. */
export function validateOptions<T extends Partial<PrismaModuleOptions>>(
  options: T,
  where: string,
): T {
  if (typeof options !== 'object' || options === null)
    throw new TypeError(`${where}: options must be an object`);

  const unknown = Object.keys(options).filter((k) => !KNOWN.has(k));

  if (unknown.length > 0)
    throw new TypeError(
      `${where}: unknown option${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}` +
        ' (PrismaClient constructor options go in `options`)',
    );

  const { client } = options;

  if (
    client === undefined ||
    client === null ||
    (typeof client !== 'object' && !isClientClass(client))
  )
    throw new TypeError(`${where}: client must be your generated PrismaClient class or a client`);

  const adapters: string[] = (['connection', 'sql'] as const).filter(
    (k) => options[k] !== undefined,
  );

  if (options.options?.adapter !== undefined) adapters.push('options.adapter');

  if (!isClientClass(client)) {
    const extra = [...adapters, ...(options.options ? ['options'] : [])];

    if (extra.length > 0)
      throw new TypeError(
        `${where}: ${extra.join(' and ')} can't be used with a client you built (give the class instead)`,
      );

    return options;
  }

  if (adapters.length > 1)
    throw new TypeError(
      `${where}: give one of connection, sql or options.adapter, not ${adapters.join(' and ')}`,
    );

  if (options.schema !== undefined && options.connection === undefined && options.sql === undefined)
    throw new TypeError(`${where}: schema applies to connection or sql (PrismaBunSql) only`);

  return options;
}

/** A message or event pattern: a string, or an object matched by its sorted keys (`{ cmd: 'sum' }`). */
export type Pattern = string | number | { readonly [key: string]: unknown };

/** What a client sends: `{ pattern, data }`, plus `id` for a request that wants a reply. */
export interface ReadPacket<T = unknown> {
  pattern: unknown;
  data: T;
  id?: string | number;
}

/**
 * What a server answers, once per value: `{ id, response }`, `{ id, err }`, and
 * `isDisposed: true` on the last one (the @nestjs/microservices packet shape).
 */
export interface WritePacket<T = unknown> {
  id?: string | number;
  response?: T;
  err?: unknown;
  isDisposed?: boolean;
  status?: string;
}

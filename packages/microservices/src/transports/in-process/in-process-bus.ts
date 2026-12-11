import { IN_PROCESS_DEFAULT_NAME } from '../../microservices.constants';
import type { InProcessConnection, InProcessClientEnd } from './in-process-connection';

/** What a client reaches through the bus: a listening in-process server. */
export interface InProcessListener {
  accept(client: InProcessClientEnd): InProcessConnection;
}

/*
 * The servers listening in this process, by bus name. Kept on globalThis so that two copies
 * of this package (a bundled app next to a linked one) still meet on the same bus; nothing
 * crossing it is an instance of a class of one copy only (errors cross as messages). The key
 * is versioned: a copy with an incompatible connection shape would use another one.
 */
const KEY = Symbol.for('bunavel:microservices:in-process-bus:v1');
const registry = ((globalThis as Record<symbol, unknown>)[KEY] ??= new Map()) as Map<
  string,
  InProcessListener
>;

/** Bus names must be non-empty strings: a typo'd `undefined` would join the default bus. */
export function busName(name: unknown): string {
  if (name === undefined) return IN_PROCESS_DEFAULT_NAME;

  if (typeof name !== 'string' || name === '')
    throw new TypeError(
      `In-process transport: name must be a non-empty string, got ${String(name)}`,
    );

  return name;
}

/** Listen on `name`: like a port, one server per bus. */
export function registerListener(name: string, listener: InProcessListener): void {
  const current = registry.get(name);

  if (current && current !== listener)
    throw new Error(`An in-process microservice is already listening on bus "${name}"`);

  registry.set(name, listener);
}

/** Stop listening on `name` (only if `listener` is the one there). */
export function unregisterListener(name: string, listener: InProcessListener): void {
  if (registry.get(name) === listener) registry.delete(name);
}

export function findListener(name: string): InProcessListener | undefined {
  return registry.get(name);
}

import type { Token } from '@bunavel/core';

/*
 * @bunavel/queue, /inngest, /events, /locks and /microservices are optional peers: imported only by the
 * publisher (or the relay's leader election) that needs one, at boot. The shapes below are
 * what this package uses of them, so it typechecks (its sources ship as .ts) without them
 * installed. The specifiers stay literal so `bun build` still bundles a peer the app has
 * installed; `@ts-ignore` covers the case where it isn't (`@ts-expect-error` would fail
 * where it is).
 */

export interface QueueLike {
  add(name: string, data: unknown, options?: Record<string, unknown>): Promise<unknown>;
}

export interface QueueRegistryLike {
  getQueue(name: string): QueueLike | undefined;
}

export interface InngestLike {
  send(payload: {
    id: string;
    name: string;
    data: unknown;
    ts?: number;
    [key: string]: unknown;
  }): Promise<unknown>;
}

export interface EventEmitterLike {
  emitAsync(event: string, payload?: unknown): Promise<unknown[]>;
}

export interface LockLike {
  readonly signal: AbortSignal;
  release(): Promise<unknown>;
}

export interface LocksLike {
  readonly ttl: number;
  acquire(key: string, options?: { signal?: AbortSignal }): Promise<LockLike | null>;
}

function missing(pkg: string, module: string, error: unknown): Error {
  return new Error(`${pkg} is not installed; install it and register ${module}`, {
    cause: error,
  });
}

export async function loadQueue(): Promise<{ QueueRegistry: Token<QueueRegistryLike> }> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/queue');
  } catch (error) {
    throw missing('@bunavel/queue', 'QueueModule', error);
  }
}

export async function loadInngest(): Promise<{ Inngest: Token<InngestLike> }> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/inngest');
  } catch (error) {
    throw missing('@bunavel/inngest', 'InngestModule', error);
  }
}

export async function loadEvents(): Promise<{ EventEmitter: Token<EventEmitterLike> }> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/events');
  } catch (error) {
    throw missing('@bunavel/events', 'EventsModule', error);
  }
}

export async function loadLocks(): Promise<{ Locks: Token<LocksLike> }> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/locks');
  } catch (error) {
    throw missing('@bunavel/locks', 'LocksModule', error);
  }
}

/** What `microservicePublisher` uses of a `ClientProxy`. */
export interface MicroserviceClientLike {
  emit(pattern: unknown, data: unknown): Promise<void>;
  send(pattern: unknown, data: unknown): PromiseLike<unknown>;
}

export async function loadMicroservices(): Promise<{
  ClientsModule: { token(name: string): Token<MicroserviceClientLike> };
}> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/microservices');
  } catch (error) {
    throw missing('@bunavel/microservices', 'ClientsModule', error);
  }
}

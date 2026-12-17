import type { Token } from '@bunavel/core';
import { isModuleNotFound } from '@bunavel/core/internal';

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

/**
 * Whether `error`, or its cause (a package's missing-peer error), says one of `sdk` doesn't
 * resolve: the package itself or a subpath of it (`inngest/bun`).
 */
function sdkMissing(error: unknown, sdk: readonly string[]): boolean {
  const causes = [error, error instanceof Error ? error.cause : undefined];

  return causes.some((e) => {
    const { specifier } = (e ?? {}) as { specifier?: unknown };
    const subpath = (s: string) =>
      typeof specifier === 'string' &&
      specifier.startsWith(`${s}/`) &&
      isModuleNotFound(e, specifier);

    return sdk.some((s) => isModuleNotFound(e, s) || subpath(s));
  });
}

/**
 * The error for a package that doesn't load: not there at all (a bundle run without
 * node_modules); missing its own optional peers, `sdk`, named with the command to install them
 * since `bunavel` already brings the package; or failing for another reason, given as the cause.
 */
function missing(pkg: string, module: string, error: unknown, sdk?: string[]): Error {
  // How the app imports it: `@bunavel/queue` ships as `bunavel/queue`.
  const name = pkg.replace(/^@bunavel\//, 'bunavel/');

  if (isModuleNotFound(error, pkg) || isModuleNotFound(error, name))
    return new Error(`${name} is not installed; install bunavel and register ${module}`, {
      cause: error,
    });

  if (sdk && sdkMissing(error, sdk))
    return new Error(
      `${name} needs ${sdk.join(' and ')}: bun add ${sdk.join(' ')}, and register ${module}`,
      { cause: error },
    );

  const reason = error instanceof Error ? error.message : String(error);

  return new Error(`${name} failed to load: ${reason}`, { cause: error });
}

export async function loadQueue(): Promise<{ QueueRegistry: Token<QueueRegistryLike> }> {
  try {
    // `as string`: TypeScript doesn't follow it into a package that may be missing its own
    // peers (bun check would type-check them); Bun still bundles the literal.
    return await import('@bunavel/queue' as string);
  } catch (error) {
    throw missing('@bunavel/queue', 'QueueModule', error, ['bullmq', 'ioredis']);
  }
}

export async function loadInngest(): Promise<{ Inngest: Token<InngestLike> }> {
  try {
    // `as string`: TypeScript doesn't follow it into a package that may be missing its own
    // peers (bun check would type-check them); Bun still bundles the literal.
    return await import('@bunavel/inngest' as string);
  } catch (error) {
    throw missing('@bunavel/inngest', 'InngestModule', error, ['inngest']);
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

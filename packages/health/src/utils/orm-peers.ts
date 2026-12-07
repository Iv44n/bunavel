import type { Token } from '@bunavel/core';

/*
 * @bunavel/prisma is an optional peer, loaded like the ones in peers.ts: only by the
 * indicator that needs it, the first time it runs.
 */

/** What the ORM indicators use of a connection manager: its `ping()`. */
export interface PingableManager {
  ping(signal?: AbortSignal): Promise<void>;
}

function missing(pkg: string, module: string, error: unknown): Error {
  return new Error(`${pkg} is not installed; install it and register ${module}`, {
    cause: error,
  });
}

export async function loadPrisma(): Promise<{
  getConnectionManagerToken(name?: string): Token<PingableManager>;
}> {
  try {
    // @ts-ignore optional peer, may not be installed
    return await import('@bunavel/prisma');
  } catch (error) {
    throw missing('@bunavel/prisma', 'PrismaModule', error);
  }
}

import type { Token } from '@bunavel/core';

/*
 * @bunavel/prisma, /typeorm and /mongoose are optional peers, loaded like the ones in
 * peers.ts: only by the indicator that needs one, the first time it runs.
 */

/** What the ORM indicators use of a connection manager: its `ping()`. */
export interface PingableManager {
  ping(signal?: AbortSignal, query?: string): Promise<void>;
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

export async function loadTypeOrm(): Promise<{
  getConnectionManagerToken(name?: string): Token<PingableManager>;
}> {
  try {
    // `as string`: TypeScript doesn't follow it into a package that may be missing its own
    // peers (bun check would type-check them); Bun still bundles the literal.
    return await import('@bunavel/typeorm' as string);
  } catch (error) {
    throw missing('@bunavel/typeorm', 'TypeOrmModule', error);
  }
}

export async function loadMongoose(): Promise<{
  getConnectionManagerToken(name?: string): Token<PingableManager>;
}> {
  try {
    // `as string`: TypeScript doesn't follow it into a package that may be missing its own
    // peers (bun check would type-check them); Bun still bundles the literal.
    return await import('@bunavel/mongoose' as string);
  } catch (error) {
    throw missing('@bunavel/mongoose', 'MongooseModule', error);
  }
}

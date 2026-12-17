import type { Token } from '@bunavel/core';
import { isModuleNotFound } from '@bunavel/core/internal';
import { missing, packageMissing } from './missing-peer';

/*
 * @bunavel/prisma, /typeorm and /mongoose are optional peers, loaded like the ones in
 * peers.ts: only by the indicator that needs one, the first time it runs.
 */

/** What the ORM indicators use of a connection manager: its `ping()`. */
export interface PingableManager {
  ping(signal?: AbortSignal, query?: string): Promise<void>;
}

/**
 * A bunavel ORM package that doesn't load: not installed, or installed without its SDK (it throws
 * the missing-peer error naming it, whose cause is the SDK's resolve error). Anything else is the
 * package's own error, thrown as is.
 */
function ormMissing(pkg: string, module: string, sdk: string, error: unknown): unknown {
  if (packageMissing(error, pkg)) return missing(pkg, module, error);

  if (error instanceof Error && isModuleNotFound(error.cause, sdk))
    return missing(pkg, module, error, [sdk]);

  return error;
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
    throw ormMissing('@bunavel/typeorm', 'TypeOrmModule', 'typeorm', error);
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
    throw ormMissing('@bunavel/mongoose', 'MongooseModule', 'mongoose', error);
  }
}

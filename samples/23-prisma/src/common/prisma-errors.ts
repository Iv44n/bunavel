import { ErrorMappers, Injectable, NotFoundException, inject } from 'bunavel';
import { Prisma } from '../generated/prisma/client';

/**
 * Prisma raises its own error class (with codes like P2025), so the built-in database mapping
 * doesn't see it. This mapper answers the one the repositories rely on: update() and delete()
 * on a missing row throw P2025, a 404 naming the model ("Cat not found").
 */
@Injectable()
export class PrismaErrors {
  constructor() {
    inject(ErrorMappers).add((error) => {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined;

      if (error.code === 'P2025') {
        const model = (error.meta as { modelName?: string } | undefined)?.modelName;

        return new NotFoundException(`${model ?? 'Record'} not found`);
      }

      return undefined;
    });
  }
}

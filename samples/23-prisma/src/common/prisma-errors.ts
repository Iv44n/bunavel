import { ErrorMappers, Injectable, inject } from 'bunavel';
import { prismaErrors } from 'bunavel/prisma';

/**
 * Prisma raises its own error class (with codes like P2025), so the built-in database mapping
 * doesn't see it. `prismaErrors()` answers them the same way; the one the repositories rely on
 * is P2025 (update() and delete() on a missing row), a 404 naming the model ("Cat not found").
 */
@Injectable()
export class PrismaErrors {
  constructor() {
    inject(ErrorMappers).add(prismaErrors());
  }
}

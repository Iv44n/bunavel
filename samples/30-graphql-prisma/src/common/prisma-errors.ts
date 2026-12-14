import { ErrorMappers, Injectable, inject } from 'bunavel';
import { prismaErrors } from 'bunavel/prisma';

/**
 * Prisma raises its own error class (with codes like P2002), so the built-in database mapping
 * doesn't see it. `prismaErrors()` answers the common ones on routes and resolvers alike: a
 * unique violation is a 409, a foreign key naming a missing row a 422 (Postgres says which
 * side failed in its message, so a server not running in English answers 409), a missing
 * record a 404.
 */
@Injectable()
export class PrismaErrors {
  constructor() {
    inject(ErrorMappers).add(
      prismaErrors({
        // An adoption by a missing owner is an answer this API gives, not a bug: the default
        // warns for missingReference, so log it quietly instead.
        onMappedError: (_error, mapped, _ctx, kind) =>
          console.debug(`[prisma] ${kind} answered ${mapped.status}`),
      }),
    );
  }
}

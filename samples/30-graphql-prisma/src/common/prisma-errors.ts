import {
  ConflictException,
  ErrorMappers,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
  inject,
} from 'bunavel';
import { Prisma } from '../generated/prisma/client';

/**
 * Prisma raises its own error class (with codes like P2002), so the built-in database mapping
 * doesn't see it. This mapper answers the common ones on routes and resolvers alike.
 */
@Injectable()
export class PrismaErrors {
  constructor() {
    inject(ErrorMappers).add((error) => {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined;

      if (error.code === 'P2002') return new ConflictException('Already exists');

      if (error.code === 'P2025') return new NotFoundException('Record not found');

      // A foreign key naming a row that doesn't exist.
      if (error.code === 'P2003')
        return new UnprocessableEntityException('Related record not found');

      return undefined;
    });
  }
}

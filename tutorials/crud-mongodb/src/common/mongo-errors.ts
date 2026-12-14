import { ConflictException, ErrorMappers, Injectable, inject } from 'bunavel';

interface DuplicateKeyError {
  code: 11000;
  keyValue?: Record<string, unknown>;
}

const isDuplicateKey = (error: unknown): error is DuplicateKeyError =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

/** A unique index refused a write (MongoDB error 11000): answer 409 naming the field. */
@Injectable()
export class MongoErrors {
  constructor() {
    inject(ErrorMappers).add((error) => {
      if (!isDuplicateKey(error)) return undefined;

      const field = Object.keys(error.keyValue ?? {})[0] ?? 'value';

      return new ConflictException(`This ${field} is already taken`, { cause: error });
    });
  }
}

import { inject, Injectable } from '@bunavel/core';
import { IDEMPOTENCY_OPTIONS } from '../idempotency.constants';
import type { IdempotencyStore, IdempotencyStoreFactory } from '../interfaces/store.interface';
import { MemoryIdempotencyStore } from './memory.store';

const isFactory = (s: IdempotencyStore | IdempotencyStoreFactory): s is IdempotencyStoreFactory =>
  typeof (s as IdempotencyStoreFactory).create === 'function' &&
  typeof (s as IdempotencyStore).claim !== 'function';

/**
 * Holds the store the module was configured with (`inject(IdempotencyStorage).store`), built
 * from a factory with the app's providers, set up at boot and closed at shutdown.
 */
@Injectable()
export class IdempotencyStorage {
  private readonly options = inject(IDEMPOTENCY_OPTIONS);
  readonly store: IdempotencyStore = this.build();

  private build(): IdempotencyStore {
    const s = this.options.store;

    if (s === undefined) return new MemoryIdempotencyStore();

    if (!isFactory(s)) return s;

    return s.create((token) => inject(token, { optional: true }) ?? undefined);
  }

  async onModuleInit(): Promise<void> {
    await this.store.init?.();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.store.close?.();
  }
}

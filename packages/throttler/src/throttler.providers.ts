import type { Token } from '@bunavel/core';
import type { ResolvedThrottlerOptions } from './interfaces/throttler-module-options.interface';
import { MemoryThrottlerStorage } from './storage/memory.storage';
import { ThrottlerStorage } from './storage/throttler.storage';
import { THROTTLER_OPTIONS } from './throttler.constants';

export const storageProvider = {
  provide: ThrottlerStorage,
  inject: [THROTTLER_OPTIONS] as Token[],
  useFactory: (o: ResolvedThrottlerOptions) => o.storage ?? new MemoryThrottlerStorage(),
};

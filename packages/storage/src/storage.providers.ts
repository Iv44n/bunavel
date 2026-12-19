import type { Provider } from '@bunavel/core';
import { StorageMount } from './storage.mount';

/** Provided by both `forRoot()` and `forRootAsync()`, beside `Storage` itself. */
export const providers: Provider[] = [StorageMount];

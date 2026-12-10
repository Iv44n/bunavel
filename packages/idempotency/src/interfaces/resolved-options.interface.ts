import type { Context } from '@bunavel/http';
import type { IdempotencyEvent } from './event.interface';
import type { Awaitable, InFlightPolicy } from './module-options.interface';
import type { IdempotencyStore, IdempotencyStoreFactory } from './store.interface';

/** Module options, checked and with defaults. @internal */
export interface ResolvedIdempotencyOptions {
  store: IdempotencyStore | IdempotencyStoreFactory | undefined;
  ttl: number;
  header: string;
  required: boolean;
  methods: ReadonlySet<string>;
  fingerprint: false | ((ctx: Context) => Awaitable<string>) | undefined;
  scope: (ctx: Context) => string | null | undefined;
  lockTimeout: number;
  inFlight: InFlightPolicy;
  maxBodySize: number;
  storeClientErrors: boolean;
  retryableStatuses: ReadonlySet<number>;
  maxRequestBodySize: number;
  maxHeldWork: number;
  headers: ReadonlySet<string>;
  docsUrl: string | undefined;
  onEvent: ((event: IdempotencyEvent) => void) | undefined;
}

import type { ModuleImport, ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';

/**
 * Filled in by `@bunavel/microservices` (declaration merging) with its option, server and app
 * types, so `connectMicroservice()` and `Bunavel.createMicroservice()` are typed without this
 * package depending on it:
 *
 *   declare module '@bunavel/http' {
 *     interface MicroserviceTypes { options: MicroserviceOptions; microservice: Microservice; application: MicroserviceApplication }
 *   }
 */
export interface MicroserviceTypes {}

type MicroserviceType<K extends string> = MicroserviceTypes extends { [P in K]: infer T }
  ? T
  : never;
/** `connectMicroservice()`'s options: never until `bunavel/microservices` is imported. */
export type MicroserviceConnectOptions = MicroserviceType<'options'>;
/** What `connectMicroservice()` returns. */
export type ConnectedMicroservice = MicroserviceType<'microservice'>;
/** What `Bunavel.createMicroservice()` resolves to. */
export type StandaloneMicroservice = MicroserviceType<'application'>;

/** A started-on-demand microservice, as the app holds it. */
export interface MicroserviceLike {
  start(): Promise<void>;
}

/** What a hybrid app hands the microservices package. */
export interface HybridAppInternals {
  container: Container;
  root: ModuleRef;
  /** The HTTP app's global guards, interceptors and filters (live arrays). */
  globals: {
    guards: readonly unknown[];
    interceptors: readonly unknown[];
    filters: readonly unknown[];
  };
}

/** @internal What `@bunavel/microservices` registers when it loads. */
export interface MicroserviceHost {
  connect(app: HybridAppInternals, options: unknown): MicroserviceLike;
  /** Bootstraps the module itself, so it works whichever copy of this package called it. */
  createStandalone(root: ModuleImport, options: unknown): Promise<unknown>;
}

// On globalThis, so it's found even if two copies of this package are installed.
const HOST = Symbol.for('bunavel:microservice-host');

type HostSlot = { [HOST]?: MicroserviceHost };

/** @internal Called by `@bunavel/microservices` when it loads. */
export function registerMicroserviceHost(host: MicroserviceHost): void {
  (globalThis as HostSlot)[HOST] = host;
}

/** @internal The registered host, or a clear error naming the import that's missing. */
export function microserviceHost(method: string): MicroserviceHost {
  const host = (globalThis as HostSlot)[HOST];

  if (!host)
    throw new Error(
      `${method}() needs the microservices package: import 'bunavel/microservices' (or '@bunavel/microservices') once, for its side effects, not only its types`,
    );

  return host;
}

/** @internal An HTTP app's connected microservices. */
export class HybridMicroservices {
  private readonly list: MicroserviceLike[] = [];
  private readonly app: HybridAppInternals;

  constructor(
    container: Container,
    root: ModuleRef,
    config: {
      globalGuards: readonly unknown[];
      globalInterceptors: readonly unknown[];
      globalFilters: readonly unknown[];
    },
  ) {
    const {
      globalGuards: guards,
      globalInterceptors: interceptors,
      globalFilters: filters,
    } = config;

    this.app = { container, root, globals: { guards, interceptors, filters } };
  }

  get all(): readonly ConnectedMicroservice[] {
    return this.list as unknown as readonly ConnectedMicroservice[];
  }

  connect(options: MicroserviceConnectOptions): ConnectedMicroservice {
    const microservice = microserviceHost('connectMicroservice').connect(this.app, options);

    this.list.push(microservice);

    return microservice as unknown as ConnectedMicroservice;
  }

  async startAll(): Promise<void> {
    for (const microservice of this.list) await microservice.start();
  }
}

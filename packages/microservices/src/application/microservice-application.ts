import type { ModuleRef } from '@bunavel/core';
import type { Container } from '@bunavel/core/internal';
import type { AnyExceptionFilter, AnyGuard, AnyInterceptor } from '@bunavel/http';
import { ApplicationContext } from '@bunavel/http/internal';
import type { RpcContext } from '../context/rpc.context';
import type { MicroserviceOptions } from '../interfaces/microservice-options.interface';
import type { PreRequestHook } from '../interfaces/pre-request-hook.interface';
import type { ServerTransport } from '../interfaces/transport.interface';
import type { ServerLogger } from '../server/microservice-server';
import { Microservice } from './microservice';

type Enhancer<T> = (new (...args: never[]) => T) | T;

/**
 * A standalone microservice: the app without HTTP, serving message handlers over one
 * transport. get(), init(), close() and enableShutdownHooks() work as on the HTTP app; close()
 * drains handlers in flight before closing connections.
 */
export class MicroserviceApplication extends ApplicationContext {
  private readonly microservice: Microservice;

  /** @internal Built by `Bunavel.createMicroservice()`. */
  constructor(container: Container, root: ModuleRef, options: MicroserviceOptions) {
    const microservice = new Microservice(container, root, options);

    super(container, root, {
      prepare: () => {},
      // close()'s server step; normally a no-op by then, the server closed in onApplicationShutdown.
      stop: () => microservice.close(),
    });
    this.microservice = microservice;
  }

  get transport(): ServerTransport {
    return this.microservice.transport;
  }

  /** The TCP port bound (useful with `port: 0`). */
  get port(): number | undefined {
    return this.microservice.port;
  }

  get logger(): ServerLogger {
    return this.microservice.logger;
  }
  set logger(logger: ServerLogger) {
    this.microservice.logger = logger;
  }

  get onUnhandledError(): (error: unknown, ctx: RpcContext) => void {
    return this.microservice.onUnhandledError;
  }
  set onUnhandledError(fn: (error: unknown, ctx: RpcContext) => void) {
    this.microservice.onUnhandledError = fn;
  }

  useGlobalGuards(...guards: Enhancer<AnyGuard>[]): this {
    this.microservice.useGlobalGuards(...guards);

    return this;
  }

  useGlobalInterceptors(...interceptors: Enhancer<AnyInterceptor>[]): this {
    this.microservice.useGlobalInterceptors(...interceptors);

    return this;
  }

  useGlobalFilters(...filters: Enhancer<AnyExceptionFilter>[]): this {
    this.microservice.useGlobalFilters(...filters);

    return this;
  }

  /** Run `hooks` before guards on every message and event (see Microservice.registerPreRequestHook). */
  registerPreRequestHook(...hooks: PreRequestHook[]): this {
    this.microservice.registerPreRequestHook(...hooks);

    return this;
  }

  /** Initialize the app (onModuleInit, onApplicationBootstrap), then start receiving messages. */
  async listen(): Promise<void> {
    await this.init();
    await this.microservice.start();
  }
}

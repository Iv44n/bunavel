import type { Instrumentation } from '@bunavel/core/internal';
import { HeldScopes } from '../http/compiler/held-scopes';
import type { Context } from '../http/context';
import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import type { HtmlDef } from '../http/html/html.interface';
import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { Enhancer } from '../http/interfaces/enhancer.interface';
import type { ExceptionFilter } from '../http/interfaces/exception-filter.interface';
import type { Interceptor } from '../http/interfaces/interceptor.interface';
import type { MiddlewareItem } from '../http/middleware/middleware.interface';
import type { VersioningOptions } from '../http/routing/interfaces/versioning-options.interface';
import type { GlobalPrefix } from '../http/routing/utils/global-prefix';
import type { StaticDef } from '../http/static/static.interface';
import type { MountDef } from './application.types';

/**
 * What the app was configured with before routes compile: global enhancers and middleware,
 * error mappers, mounts, static directories, HTML pages, versioning and the global prefix.
 */
export class ApplicationConfig {
  readonly globalGuards: Enhancer<CanActivate>[] = [];
  readonly globalInterceptors: Enhancer<Interceptor>[] = [];
  readonly globalFilters: Enhancer<ExceptionFilter>[] = [];
  readonly globalMiddleware: MiddlewareItem[] = [];
  readonly errorMappers: ErrorMapper[] = [];
  defaultErrorMappings = true;
  /** The default for @CancelOnDisconnect() (see app.cancelOnDisconnect()). */
  cancelOnDisconnect = false;
  /** Request scopes waiting for work an abort left running (capped by shutdownTimeout). */
  readonly held = new HeldScopes(() => 10_000);
  readonly mounts: MountDef[] = [];
  readonly statics: StaticDef[] = [];
  readonly htmlPages: HtmlDef[] = [];
  /** app.enableVersioning(): undefined leaves routes unversioned (and costs nothing). */
  versioning: VersioningOptions | undefined;
  /** app.setGlobalPrefix(), normalized. */
  globalPrefix: GlobalPrefix | undefined;
  /** The app's observability hooks (set by Application): routes observe requests through it. */
  instrumentation: Instrumentation | undefined;
  /** The app's DI container, stamped on synthetic routes' RouteInfo (`app`). */
  app: object | undefined;

  constructor(
    /**
     * Calls the app's onUnhandledError, looked up on each call: compiled routes keep this
     * function, so assigning `app.onUnhandledError` after compiling still takes effect.
     */
    readonly onUnhandled: (error: unknown, ctx: Context) => void,
  ) {}
}

import type { ErrorMapper } from '../http/error-mapping/error-mapper.interface';
import type { CanActivate } from '../http/interfaces/can-activate.interface';
import type { Enhancer } from '../http/interfaces/enhancer.interface';
import type { ExceptionFilter } from '../http/interfaces/exception-filter.interface';
import type { Interceptor } from '../http/interfaces/interceptor.interface';
import type { GlobalPrefixOptions } from '../http/routing/interfaces/global-prefix-options.interface';
import type { VersioningOptions } from '../http/routing/interfaces/versioning-options.interface';
import { toGlobalPrefix } from '../http/routing/utils/global-prefix';
import { checkVersioningOptions } from '../http/routing/utils/version-extractors';
import { ApplicationConfig } from './application-config';
import { ApplicationContext } from './application-context';
import { checkMappers } from './application-helpers';
import type { RoutesResolver } from './routes-resolver';

/**
 * The settings that shape how routes compile: global enhancers, error mapping, cancellation,
 * versioning and the global prefix. Application adds the server, middleware and assets.
 */
export abstract class ConfigurableApplication extends ApplicationContext {
  protected abstract readonly config: ApplicationConfig;
  protected abstract readonly resolver: RoutesResolver;

  /** Throws once routes have compiled: `what` can only be configured before. */
  protected beforeCompile(what: string): void {
    if (this.resolver.compiled)
      throw new Error(`${what} must be called before listen(), init() or handle()`);
  }

  useGlobalGuards(...guards: Enhancer<CanActivate>[]): this {
    this.config.globalGuards.push(...guards);

    return this;
  }
  useGlobalInterceptors(...interceptors: Enhancer<Interceptor>[]): this {
    this.config.globalInterceptors.push(...interceptors);

    return this;
  }
  useGlobalFilters(...filters: Enhancer<ExceptionFilter>[]): this {
    this.config.globalFilters.push(...filters);

    return this;
  }

  /**
   * App-wide @CancelOnDisconnect(): when the client goes away, the outermost interceptor's
   * next() rejects at once (routes and resolvers; a route's own setting wins). Off by default,
   * which keeps a listener off every request's signal. Call before listen(), init() or handle().
   */
  cancelOnDisconnect(enabled = true): this {
    this.beforeCompile('cancelOnDisconnect()');
    this.config.cancelOnDisconnect = enabled;

    return this;
  }

  /**
   * Turn known non-HTTP errors into HTTP responses instead of 500s. Each mapper returns an
   * HttpException or undefined; the first hit wins, and exception filters then see the
   * mapped exception (a filter whose @Catch() names the original type still gets the original).
   * Database constraint errors are mapped by default (`sqlErrors()`); passing your own
   * `sqlErrors({...})` replaces that default. Call before listen(), init() or handle().
   *
   *   app.mapErrors(validationErrors(), (e) => e instanceof OutOfStock ? new ConflictException('Out of stock') : undefined);
   */
  mapErrors(...mappers: ErrorMapper[]): this {
    this.beforeCompile('mapErrors()');
    this.config.errorMappers.push(...checkMappers(mappers));

    return this;
  }

  /** Drop the built-in mappings (`sqlErrors()`), keeping only those passed to mapErrors(). */
  disableDefaultErrorMappings(): this {
    this.beforeCompile('disableDefaultErrorMappings()');
    this.config.defaultErrorMappings = false;

    return this;
  }

  /**
   * Versioned routes, declared with @Version() or `@Controller({ path, version })`. URI
   * versions (`/v2/users`) become static routes of their own; header, media-type and custom
   * versions read the request once, and only on paths that have versioned handlers. A
   * version no handler answers gets the 404. Call before listen(), init() or handle().
   *
   *   app.enableVersioning({ type: 'uri' });                                  // /v2/users
   *   app.enableVersioning({ type: 'header', header: 'X-API-Version' });
   *   app.enableVersioning({ type: 'media-type', key: 'v=' });               // Accept: application/json;v=2
   *   app.enableVersioning({ type: 'custom', extractor: (req) => ['3', '2'] });
   */
  enableVersioning(options: VersioningOptions): this {
    this.beforeCompile('enableVersioning()');
    checkVersioningOptions(options);
    this.config.versioning = options;

    return this;
  }

  /**
   * A path prefix for every controller route (and @Sse() route) and every gateway's upgrade
   * path, ahead of the version segment: `/api/v2/users`. Mounts, static files and HTML pages
   * keep the paths they were given. Call before listen(), init() or handle().
   *
   *   app.setGlobalPrefix('api', { exclude: ['health', { path: 'webhooks/*', method: 'POST' }] });
   */
  setGlobalPrefix(prefix: string, options?: GlobalPrefixOptions): this {
    this.beforeCompile('setGlobalPrefix()');
    this.config.globalPrefix = toGlobalPrefix(prefix, options);

    return this;
  }
}

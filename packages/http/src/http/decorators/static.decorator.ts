import { STATIC_ROUTE } from '../http.constants';
import { enhancer, type EnhancerDecorator } from './enhancer.decorator';

/**
 * Marks a GET route whose answer never changes. The handler runs once, when the app starts,
 * and Bun sends its response from native code, without running JavaScript per request; Bun
 * also adds an ETag and answers a matching If-None-Match with 304.
 *
 * Only when nothing else would run on the route: no guards, interceptors, middleware,
 * request-scoped providers, header or media-type versioning, or call observers (LoggerModule's
 * access logs and request ids, telemetry). Otherwise the route is served as usual, calling the
 * handler on every request. Startup fails for a route that isn't GET, an @Sse() route, one with
 * schemas, or a path (prefixes included) with a `:param` or `*`. The handler runs while routes
 * compile, before onApplicationBootstrap hooks, with a context that has no real request; it may
 * set a status and headers, and must return its value synchronously, not a stream or a file.
 */
export function Static(): EnhancerDecorator {
  return enhancer('metadata', [[STATIC_ROUTE, true]]);
}

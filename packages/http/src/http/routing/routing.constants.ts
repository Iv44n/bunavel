import { InjectionToken } from '@bunavel/core';
import type { RouteTree } from './interfaces/route-tree.interface';

/**
 * A version that matches every request: under URI versioning the route has no version
 * segment; under the other types it answers any version no other handler on the path claims.
 */
export const VERSION_NEUTRAL: unique symbol = Symbol.for('bunavel:version-neutral');

/** Class-level @Version() or `@Controller({ version })`. */
export const VERSION = Symbol.for('bunavel:version');
/** Method-level @Version(), by method name. */
export const METHOD_VERSIONS = Symbol.for('bunavel:method-versions');

/** The route tree one RouterModule.register() call holds. */
export const ROUTE_TREE = new InjectionToken<readonly RouteTree[]>('ROUTE_TREE');

/** The URI segment's default prefix: `/v2/users`. */
export const DEFAULT_URI_PREFIX = 'v';
/** The media-type parameter that names the version: `Accept: application/json;v=2`. */
export const DEFAULT_MEDIA_TYPE_KEY = 'v=';

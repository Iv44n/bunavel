import type { BunRequest, Server } from 'bun';
import type { BunHandler } from '../../compiler/compiler.types';
import { CORS_OPTIONS } from '../../cors/cors.constants';
import type { HttpMethod } from '../../interfaces/http-method.interface';
import { Router, type Routes } from '../../router/router';
import { pathnameOf } from '../../../utils/pathname-of';
import { VersionExtractionError, type VersionExtractor } from './version-extractors';

type Entry = { handler: BunHandler; owner: string; cors: unknown };
type Slot = {
  path: string;
  method: HttpMethod;
  /** Unversioned or VERSION_NEUTRAL: answers what no version claims. */
  neutral: Entry | undefined;
  versions: Map<string, Entry>;
};

/** How place() answers what no handler claims. */
export interface VersionMisses {
  /** The observed 404, for a version nothing answers. */
  notFound: BunHandler;
  /** A custom extractor's failure, through app.use() middleware, the global filters and observation. */
  failed: (req: Request, server: Server<unknown>, error: unknown) => Response | Promise<Response>;
}

/**
 * Controller routes under header, media-type or custom versioning, collected while
 * controllers compile and placed in the table afterwards: a path and method with only an
 * unversioned (or neutral) handler goes in as is; one with versions gets a dispatcher that
 * reads the request's version once.
 */
export class VersionedRoutes {
  private readonly slots = new Map<string, Slot>();

  /**
   * Two handlers for one path, method and version (or two neutral ones) fail the boot, as do
   * versions of one path and method with different @Cors(): a preflight names no version.
   */
  add(
    path: string,
    method: HttpMethod,
    version: string | undefined,
    handler: BunHandler,
    owner: string,
    metadata: ReadonlyMap<unknown, unknown>,
  ): void {
    const key = `${method} ${path}`;
    let slot = this.slots.get(key);

    if (!slot)
      this.slots.set(key, (slot = { path, method, neutral: undefined, versions: new Map() }));

    const taken = version === undefined ? slot.neutral : slot.versions.get(version);

    if (taken) {
      throw new Error(
        `Duplicate route ${method} ${path} ${version === undefined ? '(unversioned or VERSION_NEUTRAL)' : `version '${version}'`} ` +
          `(in ${owner}, already served by ${taken.owner})`,
      );
    }

    const cors = metadata.get(CORS_OPTIONS);
    const other = slot.neutral ?? slot.versions.values().next().value;

    if (other && !Bun.deepEquals(other.cors, cors)) {
      throw new Error(
        `${method} ${path}: ${owner} and ${other.owner} serve versions of one route with different @Cors() ` +
          'settings. A CORS preflight carries no version, so it could only answer for one of them: ' +
          'give every version of a path and method the same @Cors()',
      );
    }

    const entry = { handler, owner, cors };

    if (version === undefined) slot.neutral = entry;
    else slot.versions.set(version, entry);
  }

  /**
   * Puts every collected route in `routes`. `defaults`: the versions a request naming none
   * is served as (defaultVersion).
   */
  place(
    routes: Routes,
    extract: VersionExtractor,
    defaults: readonly string[],
    misses: VersionMisses,
  ): void {
    let router: Router | undefined;
    // Built on the first miss, over the route table (useHtml() pages are layered on later, so
    // a miss never falls through to a page).
    const fallback = () => (router ??= new Router(routes));

    for (const slot of this.slots.values()) {
      const methods = (routes[slot.path] ??= {});

      if (methods[slot.method])
        throw new Error(
          `Duplicate route ${slot.method} ${slot.path} (it conflicts with an existing route)`,
        );

      methods[slot.method] =
        slot.versions.size === 0
          ? slot.neutral!.handler
          : dispatcher(
              new Map([...slot.versions].map(([v, e]) => [v, e.handler])),
              slot.neutral?.handler ?? passOn(fallback, slot, misses.notFound),
              extract,
              defaults,
              misses.failed,
            );
    }

    this.slots.clear();
  }

  clear(): void {
    this.slots.clear();
  }
}

/** The paths each request has already been tried on, so the next miss skips them. */
const tried = new WeakMap<Request, Set<string>>();

/**
 * A miss on a versioned path (no handler for the version, no neutral one) goes on to the
 * route Bun would have picked without the paths already missed on: '/users/me' (version 2
 * only) passes a version-1 request to '/users/:id', which may pass a version-3 one on to
 * '/users/*' or a mount. Only when nothing is left is it the 404. The table is matched
 * (mounts and static prefixes included) by one router built on the first miss; only misses
 * pay for it.
 */
function passOn(fallback: () => Router, slot: Slot, notFound: BunHandler): BunHandler {
  return (req, server) => {
    let skip = tried.get(req);

    if (!skip) tried.set(req, (skip = new Set()));

    skip.add(slot.path);
    const match = fallback().match(req.method, pathnameOf(req.url), skip);

    if (!match) return notFound(req, server);

    // Each route is tried at most once per request, so a chain of misses always ends.
    skip.add(match.path);
    Object.defineProperty(req, 'params', { value: match.params, configurable: true });

    return match.handler(req as BunRequest, server);
  };
}

function dispatcher(
  byVersion: ReadonlyMap<string, BunHandler>,
  fallback: BunHandler,
  extract: VersionExtractor,
  defaults: readonly string[],
  failed: VersionMisses['failed'],
): BunHandler {
  // Resolved now: what a request naming no version gets.
  let unnamed: BunHandler | undefined;

  for (const d of defaults) if ((unnamed = byVersion.get(d))) break;

  unnamed ??= fallback;

  return (req, server) => {
    const asked = extract(req);

    if (typeof asked === 'string') return (byVersion.get(asked) ?? fallback)(req, server);

    if (asked === undefined) return unnamed(req, server);

    if (asked instanceof VersionExtractionError) return failed(req, server, asked.error);

    for (const v of asked) {
      const handler = byVersion.get(v);

      if (handler) return handler(req, server);
    }

    return fallback(req, server);
  };
}

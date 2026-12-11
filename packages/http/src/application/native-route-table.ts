import type { BunHandler } from '../http/compiler/compiler.types';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import { Router, type Routes } from '../http/router/router';
import type { NativeFile } from '../http/static/native-files';
import { existsIn } from '../http/static/native-guard';
import type { StaticDef } from '../http/static/static.interface';
import type { ApplicationConfig } from './application-config';
import type { MiddlewareResolver } from './middleware-resolver';

export type RouteTable<T> = Record<string, Partial<Record<HttpMethod, BunHandler | T>>>;

/**
 * Builds the route table NativeStaticRoutes hands to Bun.serve: the base table with a
 * Response per native file and method, where nothing else would answer first.
 * @internal
 */
export class NativeRouteTable {
  /** matchesPath() per file URL and method, for this compile's middleware. */
  private readonly decisions = new Map<string, boolean>();

  constructor(
    private readonly config: ApplicationConfig,
    private readonly middleware: MiddlewareResolver,
    /** Memo size bound. */
    private readonly maxDecisions: number,
  ) {}

  /** Forgets the middleware decisions (a new compile). */
  reset(): void {
    this.decisions.clear();
  }

  /**
   * The base table with a Response per native file and method, skipping a method where
   * middleware would run on the file's URL, or another route would answer it first: an
   * exact or ':param' route, a longer wildcard, another directory's prefix, a HEAD-only
   * route. (Root files only ever answer what no route matches.)
   */
  build(
    routes: RouteTable<unknown>,
    eligible: StaticDef[],
    files: Map<StaticDef, NativeFile[]>,
  ): RouteTable<unknown> {
    const out: RouteTable<unknown> = { ...routes };
    const router = new Router(routes as Routes);
    const claimed = new Set<string>();
    const shadows = this.rootShadows(files);
    // What app.use() middleware would have added (see NativeStaticEffect); the file's own win.
    const added = this.middleware.nativeHeaders;

    for (const def of eligible) {
      const own = def.key === undefined ? undefined : routes[def.key];
      const earlier = shadows.get(def);
      const extra = def.middleware ? added : undefined;

      if (earlier === null) continue;

      for (const { url, file, headers } of files.get(def) ?? []) {
        if (claimed.has(url)) continue;

        if (earlier !== undefined && earlier.some((d) => existsIn(d, file.slice(def.dir.length))))
          continue;

        // Requests reach this directory: no other route answers them first.
        const routed = (method: 'GET' | 'HEAD') => {
          const match = router.match(method, url);

          return !match || (own !== undefined && match.handler === own[method]);
        };

        const reachGet = routed('GET');
        const reachHead = routed('HEAD');

        if (!reachGet && !reachHead) continue;

        // The first directory a URL reaches answers it, natively or (under middleware) not.
        claimed.add(url);
        const get = reachGet && !this.covered('GET', url, def.middleware);
        const head = reachHead && !this.covered('HEAD', url, def.middleware);

        if (!get && !head) continue;

        // Bun answers HEAD with the GET route when there's no HEAD one: keep HEAD in JavaScript.
        const headInJs = get && !head ? (routes[url]?.HEAD ?? own?.HEAD) : undefined;

        if (get && !head && headInJs === undefined) continue;

        const res = new Response(Bun.file(file), { headers: { ...extra, ...headers } });

        out[url] = {
          ...routes[url],
          ...(get && { GET: res }),
          ...(head ? { HEAD: res } : headInJs !== undefined ? { HEAD: headInJs } : {}),
        };
      }
    }

    return out;
  }

  /**
   * Root directories are tried in order, so a root directory's file may only go native
   * where no earlier root directory could answer: for each root directory, the earlier
   * ones (whose entries must be checked per file), or null when an earlier one isn't
   * served natively (not eligible, or its watcher failed), so its contents aren't followed.
   */
  private rootShadows(files: Map<StaticDef, NativeFile[]>): Map<StaticDef, StaticDef[] | null> {
    const out = new Map<StaticDef, StaticDef[] | null>();
    const before: StaticDef[] = [];
    let blocked = false;

    for (const def of this.config.statics) {
      if (def.key !== undefined) continue;

      if (blocked) out.set(def, null);
      else if (before.length > 0) out.set(def, [...before]);

      if (!files.has(def)) blocked = true;

      before.push(def);
    }

    return out;
  }

  /** Whether middleware would run on this file (memoized: the plan is fixed after compile()). */
  private covered(method: 'GET' | 'HEAD', url: string, all: boolean): boolean {
    const key = `${all ? 'a' : 'p'}${method[0]}${url}`;
    let hit = this.decisions.get(key);

    if (hit === undefined) {
      if (this.decisions.size >= this.maxDecisions) this.decisions.clear();

      this.decisions.set(key, (hit = this.middleware.matchesPath(method, url, all)));
    }

    return hit;
  }
}

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BunHandler } from '../http/compiler/compiler.types';
import { htmlInProcess } from '../http/html/html';
import type { HtmlDef } from '../http/html/html.interface';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import type { HtmlPaths } from '../http/router/allowed-methods';
import { Router, type Routes } from '../http/router/router';
import { pathnameOf } from '../utils/pathname-of';
import type { HtmlRoute } from './application.types';
import type { ApplicationConfig } from './application-config';
import type { FallbackCompiler } from './fallback-compiler';
import type { RouteRegistry } from './route-registry';

/** useHtml() pages: checked against the compiled routes, and served beside them. */
export class HtmlRoutesCompiler {
  /** Route keys served by an HTML page: its bundle (for listen()) and an in-process handler (for handle()). */
  private htmlRoutes = new Map<string, HtmlRoute>();
  /** Route keys a wildcard page leaves to the 404 handling (see compile()). */
  private reservedKeys: string[] = [];

  constructor(
    private readonly config: ApplicationConfig,
    private readonly registry: RouteRegistry,
    private readonly fallback: FallbackCompiler,
  ) {}

  /** `routes` with each HTML page's GET and HEAD set to `pick(page)`. */
  withHtml<T>(
    routes: Routes,
    pick: (page: HtmlRoute) => T,
  ): Record<string, Partial<Record<HttpMethod, BunHandler | T>>> {
    if (this.htmlRoutes.size === 0) return routes;

    const out: Record<string, Partial<Record<HttpMethod, BunHandler | T>>> = { ...routes };

    for (const [key, page] of this.htmlRoutes) {
      const value = pick(page);

      out[key] = { ...routes[key], GET: value, HEAD: value };
    }

    return out;
  }

  /** The pages' route keys and the reservations, for the 405's `Allow` (see allowedMethods). */
  get paths(): HtmlPaths {
    return { pages: [...this.htmlRoutes.keys()], reserved: this.reservedKeys };
  }

  /**
   * useHtml() pages. Bun serves them natively, outside the compiled table, so conflicts are
   * checked here: a GET route, mount, static prefix or gateway on the same path is an
   * error, as is a root static directory holding the base of a wildcard page (root files
   * are served by the 404 handler, which the page would replace). A wildcard page reserves
   * its exclude prefixes and the controller prefixes under it: GETs there go to the route
   * that matched them before (a ':param'), else to the 404 handling.
   */
  compile(routes: Routes): void {
    const pages = new Map<string, HtmlRoute>();

    this.htmlRoutes = pages;
    this.reservedKeys = [];

    if (this.config.htmlPages.length === 0) return;

    const claimed = (key: string) =>
      routes[key]?.GET !== undefined || routes[key]?.HEAD !== undefined;

    const owner = (key: string) => {
      const e = this.registry.entries.find(
        (x) => x.path === key && (x.method === 'GET' || x.method === '*'),
      );

      if (!e) return 'a route';

      return e.controller === 'static'
        ? `useStaticAssets('${e.handler}')`
        : `${e.controller}.${e.handler}`;
    };

    const add = (key: string, def: HtmlDef) => {
      pages.set(key, { bundle: def.bundle, inProcess: htmlInProcess(def) });
      this.registry.list({
        method: 'GET',
        path: key,
        controller: 'html',
        handler: def.bundle.index,
      });
    };

    // Read once, outside the loop: a compiled build reads these fields through a lookup.
    const statics = this.config.statics;

    for (const def of this.config.htmlPages) {
      if (claimed(def.path)) {
        throw new Error(
          `useHtml('${def.path}'): GET '${def.path}' is already served by ${owner(def.path)}`,
        );
      }

      // Root static files are served for GETs no route claims, which a wildcard page takes.
      const root = statics.find(
        (s) =>
          s.key === undefined &&
          def.base !== undefined &&
          (def.base === '' || existsSync(join(s.dir, def.base))),
      );

      if (root) {
        throw new Error(
          `useHtml('${def.path}') would shadow ${def.base === '' ? 'every file' : `the files under '${def.base}/'`} ` +
            `of useStaticAssets('${root.dir}'). Give the static files a prefix, e.g. { prefix: '/assets' }`,
        );
      }

      add(def.path, def);
    }

    // '/app/*' doesn't match '/app' itself (Bun's rule): serve the page there too, unless taken.
    for (const def of this.config.htmlPages) {
      if (def.base && !pages.has(def.base) && !claimed(def.base)) add(def.base, def);
    }

    const controllerPrefixes = new Set<string>();

    // Controllers' prefixes as served: global prefix, version segment, module path included.
    for (const base of this.registry.bases) {
      // The literal part before any ':param': '/orgs/:id/members' reserves '/orgs'.
      const segs = base.split('/');
      const at = segs.findIndex((s) => s.startsWith(':'));
      const literal = (at === -1 ? segs : segs.slice(0, at)).join('/');

      if (literal !== '' && literal !== '/') controllerPrefixes.add(literal);
    }

    // A reserved route is literal, so Bun ranks it above ':param' routes that matched these
    // paths before ('/settings' under GET '/:username'). It dispatches to whatever would have
    // answered without it, with that route's params, and to the 404 handling only on no match.
    const before: Routes = Object.fromEntries(
      Object.entries(routes).map(([key, slot]) => [key, { ...slot }]),
    );
    let fallback: Router | undefined;

    const reserved: BunHandler = (req, server) => {
      const match = (fallback ??= new Router(before)).match(req.method, pathnameOf(req.url));

      if (!match) return this.fallback.observedNotFound(req, server);

      Object.defineProperty(req, 'params', { value: match.params, configurable: true });

      return match.handler(req, server);
    };

    const reserve = (key: string, def: HtmlDef) => {
      if (claimed(key)) return; // a route of its own already answers there

      if (pages.has(key)) {
        if (!key.endsWith('/*')) return; // an exact page beats the reservation

        throw new Error(
          `useHtml('${key}') lies inside '${key.slice(0, -2)}', which useHtml('${def.path}') ` +
            'keeps for the JSON 404 (an exclude or a controller prefix)',
        );
      }

      (routes[key] ??= {}).GET = reserved;
      this.reservedKeys.push(key);
      this.registry.list({ method: 'GET', path: key, controller: 'html', handler: 'notFound' });
    };

    for (const def of this.config.htmlPages) {
      if (def.base === undefined) continue;

      if (controllerPrefixes.has(def.base)) {
        throw new Error(
          `useHtml('${def.path}'): '${def.base}' is a controller prefix, whose unmatched paths ` +
            'keep the JSON 404, so no client-side route would get the page. Move one of them',
        );
      }

      const under = (p: string) => def.base === '' || p.startsWith(`${def.base}/`);

      for (const p of new Set([...def.exclude, ...controllerPrefixes])) {
        if (!under(p)) continue;

        reserve(p, def);
        reserve(`${p}/*`, def);
      }
    }
  }
}

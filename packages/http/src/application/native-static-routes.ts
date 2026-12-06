import { lstatSync, realpathSync } from 'node:fs';
import type { BunHandler } from '../http/compiler/compiler.types';
import type { HttpMethod } from '../http/interfaces/http-method.interface';
import { Router, type Routes } from '../http/router/router';
import type { DirWatcher } from '../http/static/dir-watcher';
import {
  hasDrifted,
  MAX_NATIVE_FILES,
  MAX_SCANNED_DIRS,
  type NativeFile,
  scanNativeFiles,
} from '../http/static/native-files';
import type { StaticDef } from '../http/static/static.interface';
import type { ApplicationConfig } from './application-config';
import type { MiddlewareResolver } from './middleware-resolver';
import { RebuildScheduler } from './rebuild-scheduler';

type RouteTable<T> = Record<string, Partial<Record<HttpMethod, BunHandler | T>>>;

/** Native routes across every directory, so many directories can't stall boot either. */
export const MAX_NATIVE_TOTAL = 2048;
/** Files the resync checks per event-loop turn, so it never blocks requests for long. */
const RESYNC_SLICE = 256;

/**
 * useStaticAssets() files that listen() hands to Bun.serve as native routes, so Bun serves
 * them without running JavaScript (see StaticAssetsOptions.native). A file qualifies when
 * no middleware would run on its URL (only path-targeted middleware counts for a
 * `{ middleware: false }` directory) and no other route answers it first. Everything else,
 * and any request a native route doesn't match exactly, reaches the directory's JavaScript
 * handler. A directory is served natively only while its watcher works: changes rescan it
 * and hand Bun the new routes (`server.reload()`, see RebuildScheduler), and a directory
 * whose watcher can't start or breaks falls back to JavaScript, with a warning.
 */
export class NativeStaticRoutes {
  private eligible: StaticDef[] = [];
  /** The directories served natively now (their watcher works), with their files. */
  private readonly files = new Map<StaticDef, NativeFile[]>();
  /** Whether each directory's watcher worked at its last refresh. */
  private readonly watched = new Map<StaticDef, boolean>();
  private readonly dirty = new Set<StaticDef>();
  private readonly warned = new Set<StaticDef>();
  private readonly watchers = new Map<StaticDef, DirWatcher>();
  private readonly unsubscribe: Array<() => void> = [];
  private readonly scheduler = new RebuildScheduler(
    () => this.rebuild(),
    () => this.resync(),
  );
  private base: RouteTable<unknown> | undefined;
  private reload: ((routes: Routes) => void) | undefined;
  private checking: ReturnType<typeof setImmediate> | undefined;
  /** matchesPath() per file URL and method, for this compile's middleware. */
  private readonly decisions = new Map<string, boolean>();

  constructor(
    private readonly config: ApplicationConfig,
    private readonly middleware: MiddlewareResolver,
  ) {}

  /**
   * Picks the directories that may have native files (after the middleware is collected);
   * nothing is read yet. app.use() middleware runs on every file, so only directories that
   * opt out of it qualify then.
   */
  compile(): void {
    this.decisions.clear();
    this.eligible = this.config.statics.filter(
      (def) => def.native && !(def.middleware && this.middleware.hasGlobal),
    );
  }

  /**
   * `routes` (the final table, HTML pages included) with the native files: starts each
   * qualifying directory's watcher and scans the ones it can watch (at listen(), so apps
   * that only use handle() never pay for it).
   */
  withNative<T>(
    routes: RouteTable<T>,
    watcherFor: (def: StaticDef) => DirWatcher,
  ): RouteTable<T | Response> {
    this.base = routes;
    if (this.eligible.length === 0) return routes;
    for (const def of this.eligible) {
      if (this.watchers.has(def)) continue;
      const watcher = watcherFor(def);
      this.watchers.set(def, watcher);
      this.unsubscribe.push(
        watcher.on(() => {
          this.dirty.add(def);
          this.scheduler.schedule();
        }),
      );
    }
    const cut: string[] = [];
    for (const def of this.eligible) if (this.refresh(def, true)) cut.push(def.dir);
    if (cut.length > 0) {
      console.warn(
        `[bunavel] useStaticAssets(): only the first files of ${cut.join(', ')} are served natively ` +
          `(limits: ${MAX_NATIVE_FILES} files and ${MAX_SCANNED_DIRS} directories each, ` +
          `${MAX_NATIVE_TOTAL} files in all); the rest are served from JavaScript`,
      );
    }
    this.scheduler.startResync();
    return this.build() as RouteTable<T | Response>;
  }

  /** Where rebuilt routes go once the server is listening. */
  attach(reload: (routes: Routes) => void): void {
    this.reload = reload;
  }

  close(): void {
    this.scheduler.close();
    clearImmediate(this.checking);
    this.checking = undefined;
    for (const off of this.unsubscribe.splice(0)) off();
    this.watchers.clear();
    this.reload = undefined;
  }

  private rebuild(): void {
    for (const def of this.eligible) this.refresh(def, this.dirty.has(def));
    this.dirty.clear();
    this.reload?.(this.build() as Routes);
  }

  /**
   * Brings one directory up to date: (re)starts its watcher, following a re-pointed path,
   * then rescans it when `rescan` (or when it's back after a watcher failure). Without a
   * working watcher it is left to JavaScript. True when a limit cut the scan short.
   */
  private refresh(def: StaticDef, rescan: boolean): boolean {
    const watcher = this.ensure(def);
    this.watched.set(def, watcher.active);
    if (!watcher.active && watcher.failure !== undefined) {
      this.files.delete(def);
      if (!this.warned.has(def)) {
        this.warned.add(def);
        console.warn(
          `[bunavel] useStaticAssets('${def.dir}'): can't watch it for changes ` +
            `(${watcher.failure}), so it is served from JavaScript until a watch starts`,
        );
      }
      return false;
    }
    this.warned.delete(def);
    return rescan || !this.files.has(def) ? this.scan(def) : false;
  }

  private ensure(def: StaticDef): DirWatcher {
    const watcher = this.watchers.get(def)!;
    try {
      watcher.ensure(realpathSync(def.dir)); // also retries a failed watch, after its backoff
    } catch {
      // gone: the parent watch reports its return, and the rescan finds nothing meanwhile
    }
    return watcher;
  }

  /**
   * The backstop for lost events: a watcher that started or stopped since the last refresh,
   * or a registered file that drifted, schedules a rebuild. Files are checked a slice per
   * event-loop turn.
   */
  private resync(): void {
    if (this.checking !== undefined) return;
    const queue: Array<[StaticDef, NativeFile]> = [];
    for (const def of this.eligible) {
      if (this.ensure(def).active !== this.watched.get(def)) this.dirty.add(def);
      else for (const f of this.files.get(def) ?? []) queue.push([def, f]);
    }
    if (this.dirty.size > 0) this.scheduler.schedule();
    let i = 0;
    const step = () => {
      this.checking = undefined;
      for (const end = Math.min(i + RESYNC_SLICE, queue.length); i < end; i++) {
        const [def, f] = queue[i]!;
        if (this.dirty.has(def) || !hasDrifted(f)) continue;
        this.dirty.add(def);
        this.scheduler.schedule();
      }
      if (i < queue.length) this.checking = setImmediate(step);
    };
    step();
  }

  /** Rescans one directory within its share of the limits; true when a limit cut it short. */
  private scan(def: StaticDef): boolean {
    let others = 0;
    for (const [d, list] of this.files) if (d !== def) others += list.length;
    const maxFiles = Math.min(MAX_NATIVE_FILES, Math.max(0, MAX_NATIVE_TOTAL - others));
    const { files, truncated } = scanNativeFiles(def, { maxFiles, maxDirs: MAX_SCANNED_DIRS });
    this.files.set(def, files);
    return truncated;
  }

  /**
   * The base table with a Response per native file and method, skipping a method where
   * middleware would run on the file's URL, or another route would answer it first: an
   * exact or ':param' route, a longer wildcard, another directory's prefix, a HEAD-only
   * route. (Root files only ever answer what no route matches.)
   */
  private build(): RouteTable<unknown> {
    const routes = this.base ?? {};
    const out: RouteTable<unknown> = { ...routes };
    const router = new Router(routes as Routes);
    const claimed = new Set<string>();
    const shadows = this.rootShadows();
    for (const def of this.eligible) {
      const own = def.key === undefined ? undefined : routes[def.key];
      const earlier = shadows.get(def);
      if (earlier === null) continue;
      for (const { url, file, headers } of this.files.get(def) ?? []) {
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
        const res = new Response(Bun.file(file), { headers });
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
  private rootShadows(): Map<StaticDef, StaticDef[] | null> {
    const out = new Map<StaticDef, StaticDef[] | null>();
    const before: StaticDef[] = [];
    let blocked = false;
    for (const def of this.config.statics) {
      if (def.key !== undefined) continue;
      if (blocked) out.set(def, null);
      else if (before.length > 0) out.set(def, [...before]);
      if (!this.files.has(def)) blocked = true;
      before.push(def);
    }
    return out;
  }

  /** Whether middleware would run on this file (memoized: the plan is fixed after compile()). */
  private covered(method: 'GET' | 'HEAD', url: string, all: boolean): boolean {
    const key = `${all ? 'a' : 'p'}${method[0]}${url}`;
    let hit = this.decisions.get(key);
    if (hit === undefined) {
      if (this.decisions.size >= 4 * MAX_NATIVE_TOTAL) this.decisions.clear();
      this.decisions.set(key, (hit = this.middleware.matchesPath(method, url, all)));
    }
    return hit;
  }
}

/** Whether `dir` holds an entry (of any kind) at `rel`. */
function existsIn(def: StaticDef, rel: string): boolean {
  try {
    return lstatSync(def.dir + rel, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false; // ENOTDIR: a file where a folder would be
  }
}

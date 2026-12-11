import { realpathSync } from 'node:fs';
import type { Routes } from '../http/router/router';
import type { DirWatcher } from '../http/static/dir-watcher';
import {
  dirDrifted,
  hasDrifted,
  MAX_NATIVE_FILES,
  MAX_SCANNED_DIRS,
  type NativeFile,
  type ScannedDir,
  scanNativeFiles,
} from '../http/static/native-files';
import { dirSafe, fileState, runSliced } from '../http/static/native-guard';
import type { StaticDef } from '../http/static/static.interface';
import type { ApplicationConfig } from './application-config';
import type { MiddlewareResolver } from './middleware-resolver';
import { NativeRouteTable, type RouteTable } from './native-route-table';
import { RebuildScheduler } from './rebuild-scheduler';

/** Native routes across every directory, so many directories can't stall boot either. */
export const MAX_NATIVE_TOTAL = 2048;
/** Checks the resync and the guard make per event-loop turn, so neither blocks requests for long. */
const RESYNC_SLICE = 256;

/**
 * useStaticAssets() files that listen() hands to Bun.serve as native routes, so Bun serves
 * them without running JavaScript (see StaticAssetsOptions.native). A file qualifies when
 * no middleware would run on its URL (only path-targeted middleware counts for a
 * `{ middleware: false }` directory) and no other route answers it first. Everything else,
 * and any request a native route doesn't match exactly, reaches the directory's JavaScript
 * handler. A directory is served natively only while its watcher works: changes rescan it
 * and hand Bun the new routes (`server.reload()`, see RebuildScheduler), and a directory
 * whose watcher can't start or breaks falls back to JavaScript, with a warning. A frequent
 * lstat check (`guard()`) drops a file's native route at once when it is no longer a regular
 * file (e.g. swapped for a symlink) or its directory is no longer a real one, whether or not
 * the watcher reported it; a size or mtime change only schedules a rebuild.
 */
export class NativeStaticRoutes {
  private eligible: StaticDef[] = [];
  /** The directories served natively now (their watcher works), with their files. */
  private readonly files = new Map<StaticDef, NativeFile[]>();
  /** The directories each scan read, so the resync sees files added without an event. */
  private readonly dirs = new Map<StaticDef, ScannedDir[]>();
  /** Whether each directory's watcher worked at its last refresh. */
  private readonly watched = new Map<StaticDef, boolean>();
  private readonly dirty = new Set<StaticDef>();
  private readonly warned = new Set<StaticDef>();
  private readonly watchers = new Map<StaticDef, DirWatcher>();
  private readonly unsubscribe: Array<() => void> = [];
  private readonly scheduler = new RebuildScheduler(
    () => this.rebuild(),
    () => this.resync(),
    () => this.guard(),
  );
  private base: RouteTable<unknown> | undefined;
  private reload: ((routes: Routes) => void) | undefined;
  /** Cancels the resync's and the guard's passes in progress. */
  private checking: (() => void) | undefined;
  private guarding: (() => void) | undefined;
  private readonly table: NativeRouteTable;

  constructor(
    private readonly config: ApplicationConfig,
    private readonly middleware: MiddlewareResolver,
  ) {
    this.table = new NativeRouteTable(config, middleware, 4 * MAX_NATIVE_TOTAL);
  }

  /**
   * Picks the directories that may have native files (after the middleware is collected);
   * nothing is read yet. app.use() middleware runs on every file, so only directories that
   * opt out of it qualify then.
   */
  compile(): void {
    this.table.reset();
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
    this.checking?.();
    this.guarding?.();
    this.checking = this.guarding = undefined;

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
      this.dirs.delete(def);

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
   * a registered file that drifted, or a scanned directory whose entries changed (a file
   * added while events were lost, e.g. just after the watch started) schedules a rebuild.
   * These are checked a slice per event-loop turn.
   */
  private resync(): void {
    if (this.checking !== undefined) return;

    const tasks: Array<() => void> = [];

    const check = (def: StaticDef, drifted: () => boolean) => () => {
      if (this.dirty.has(def) || !drifted()) return;

      this.dirty.add(def);
      this.scheduler.schedule();
    };

    for (const def of this.eligible) {
      if (this.ensure(def).active !== this.watched.get(def)) this.dirty.add(def);
      else {
        for (const f of this.files.get(def) ?? []) tasks.push(check(def, () => hasDrifted(f)));

        for (const d of this.dirs.get(def) ?? []) tasks.push(check(def, () => dirDrifted(d)));
      }
    }

    if (this.dirty.size > 0) this.scheduler.schedule();

    this.checking = runSliced(tasks, RESYNC_SLICE, () => (this.checking = undefined));
  }

  /**
   * Every guardMs, by lstat, a slice per event-loop turn: a native file that is no longer a
   * regular file, or lies under a directory that is gone or became a symlink, loses its route
   * at once (the JavaScript path, which checks every request, serves it). A file whose size or
   * mtime moved is still safe to serve: it only marks the directory for the scheduled rebuild.
   */
  private guard(): void {
    if (this.guarding !== undefined) return;

    // By path, not object: a rebuild during the pass replaces the NativeFile objects.
    const unsafe = new Map<StaticDef, { files: Set<string>; dirs: string[] }>();

    const mark = (def: StaticDef) => {
      let hit = unsafe.get(def);

      if (!hit) unsafe.set(def, (hit = { files: new Set(), dirs: [] }));

      return hit;
    };

    const tasks: Array<() => void> = [];

    for (const def of this.eligible) {
      for (const [i, d] of (this.dirs.get(def) ?? []).entries())
        tasks.push(() => void (dirSafe(d, i === 0) || mark(def).dirs.push(`${d.path}/`)));

      for (const f of this.files.get(def) ?? []) {
        tasks.push(() => {
          const state = fileState(f);

          if (state === 'unsafe') mark(def).files.add(f.file);
          else if (state === 'changed' && !this.dirty.has(def)) {
            this.dirty.add(def);
            this.scheduler.schedule();
          }
        });
      }
    }

    this.guarding = runSliced(tasks, RESYNC_SLICE, () => {
      this.guarding = undefined;
      let dropped = false;

      for (const [def, hit] of unsafe) {
        const files = this.files.get(def) ?? [];
        const kept = files.filter(
          (f) => !hit.files.has(f.file) && !hit.dirs.some((dir) => `${f.file}/`.startsWith(dir)),
        );

        if (kept.length === files.length) continue;

        this.files.set(def, kept);
        this.dirty.add(def);
        dropped = true;
      }

      if (!dropped) return;

      this.reload?.(this.build() as Routes);
      this.scheduler.schedule();
    });
  }

  /** Rescans one directory within its share of the limits; true when a limit cut it short. */
  private scan(def: StaticDef): boolean {
    let others = 0;

    for (const [d, list] of this.files) if (d !== def) others += list.length;

    const maxFiles = Math.min(MAX_NATIVE_FILES, Math.max(0, MAX_NATIVE_TOTAL - others));
    const { files, dirs, truncated } = scanNativeFiles(def, {
      maxFiles,
      maxDirs: MAX_SCANNED_DIRS,
    });

    this.files.set(def, files);
    this.dirs.set(def, dirs);

    return truncated;
  }

  private build(): RouteTable<unknown> {
    return this.table.build(this.base ?? {}, this.eligible, this.files);
  }
}

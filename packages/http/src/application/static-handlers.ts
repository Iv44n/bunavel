import { DirWatcher } from '../http/static/dir-watcher';
import { serveStatic, type StaticHandler } from '../http/static/serve-static';
import type { StaticDef } from '../http/static/static.interface';

/**
 * One serveStatic() handler and one DirWatcher per useStaticAssets() directory, shared by
 * every compile and by the native routes (which rebuild on the same watcher's events).
 */
export class StaticHandlers {
  private readonly handlers = new Map<StaticDef, StaticHandler>();
  private readonly watchers = new Map<StaticDef, DirWatcher>();

  get(def: StaticDef): StaticHandler {
    let handler = this.handlers.get(def);

    if (!handler) this.handlers.set(def, (handler = serveStatic(def, this.watcher(def))));

    return handler;
  }

  watcher(def: StaticDef): DirWatcher {
    let watcher = this.watchers.get(def);

    if (!watcher) this.watchers.set(def, (watcher = new DirWatcher(def.dir)));

    return watcher;
  }

  /** Stops the directory watchers (the app is closing). */
  close(): void {
    for (const watcher of this.watchers.values()) watcher.close();
  }
}

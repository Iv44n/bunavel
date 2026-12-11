import { lstatSync, realpathSync } from 'node:fs';
import type { NativeFile, ScannedDir } from './native-files';
import type { StaticDef } from './static.interface';

/**
 * How a registered file looks now, by lstat: `unsafe` when it's no longer a regular file
 * (gone, or swapped for a symlink a native route would follow), `changed` when only its size
 * or mtime moved (still safe to serve; the rebuild refreshes its headers), else `ok`.
 * @internal
 */
export function fileState(f: NativeFile): 'ok' | 'changed' | 'unsafe' {
  try {
    const st = lstatSync(f.file, { throwIfNoEntry: false });

    if (st === undefined || !st.isFile()) return 'unsafe';

    return st.size === f.size && st.mtimeMs === f.mtimeMs ? 'ok' : 'changed';
  } catch {
    return 'unsafe'; // ENOTDIR: a file where a folder was
  }
}

/**
 * Whether a scanned directory is still a real directory (lstat), so the files under it
 * resolve where they did. The configured directory itself (`root`) may be a symlink on
 * purpose; it must still resolve where it did.
 * @internal
 */
export function dirSafe(d: ScannedDir, root: boolean): boolean {
  try {
    if (root) return realpathSync(d.path) === d.real;

    return lstatSync(d.path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

/** Whether `def`'s directory holds an entry (of any kind) at `rel`. */
export function existsIn(def: StaticDef, rel: string): boolean {
  try {
    return lstatSync(def.dir + rel, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false; // ENOTDIR: a file where a folder would be
  }
}

/**
 * Runs `tasks` `slice` at a time, one batch per event-loop turn, then `done`; so a pass over a
 * large table never blocks requests for long. Returns a cancel function. Nothing runs before
 * it returns (not even for a short list), so `done` always comes after the caller has stored
 * the cancel function, and can clear it.
 * @internal
 */
export function runSliced(tasks: Array<() => void>, slice: number, done: () => void): () => void {
  let i = 0;
  let handle: ReturnType<typeof setImmediate> | undefined;

  const step = () => {
    for (const end = Math.min(i + slice, tasks.length); i < end; i++) tasks[i]!();

    if (i < tasks.length) handle = setImmediate(step);
    else done();
  };

  handle = setImmediate(step);

  return () => clearImmediate(handle);
}

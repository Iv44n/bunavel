import { resolve } from 'node:path';
import { statSync } from 'node:fs';
import { trimChar } from '@bunavel/core/internal';
import type { StaticAssetsOptions, StaticDef } from './static.interface';

export function staticDef(dir: string, options: StaticAssetsOptions = {}): StaticDef {
  const raw = options.prefix ?? '/';

  // URL-safe ASCII only: Bun routes on the raw (encoded) path.
  if (!/^\/[A-Za-z0-9\-._~/]*$/.test(raw) || raw.includes('//') || /\/\.{1,2}(\/|$)/.test(raw)) {
    throw new Error(
      `useStaticAssets('${dir}', { prefix: '${raw}' }): prefix must be a plain path like '/static'`,
    );
  }

  const prefix = trimChar(raw, '/', 'end');
  const root = resolve(dir);
  let isDir = false;

  try {
    isDir = statSync(root).isDirectory();
  } catch {
    // reported below
  }

  if (!isDir) throw new Error(`useStaticAssets('${dir}'): ${root} is not a directory`);

  return {
    key: prefix === '' ? undefined : `${prefix}/*`,
    prefix,
    dir: root,
    // Embedded files live in memory, where Bun serves no ranges: they stay in JavaScript.
    native: (options.native ?? true) && !isEmbeddedPath(root),
    middleware: options.middleware ?? true,
  };
}

/**
 * Files embedded in a `bun build --compile` executable (`--asset ./public`) live under
 * `/$bunfs/` (`B:\~BUN\` on Windows). Bun's realpath() fails there and every mtime is 0,
 * but embedded trees hold no symlinks and never change while the process runs.
 * @internal
 */
export function isEmbeddedPath(path: string): boolean {
  // Only inside a compiled executable: on disk, '/$bunfs' would be an ordinary directory.
  if (!Bun.isStandaloneExecutable) return false;

  return path.startsWith('/$bunfs/') || /^B:[\\/]~BUN[\\/]/.test(path);
}

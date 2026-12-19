import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Removes the files in `dir` older than `maxAgeMs`: temporary files a crashed write left
 * behind. Age counts from the later of mtime and ctime, since a copy of a file can keep its
 * source's mtime while its ctime is set when the copy is made. One that vanishes meanwhile, or
 * can't be removed, is skipped.
 */
export async function sweepStale(dir: string, maxAgeMs: number, now = Date.now()): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);

  await Promise.all(
    names.map(async (name) => {
      const path = join(dir, name);
      const stats = await stat(path).catch(() => undefined);

      if (stats?.isFile() && now - Math.max(stats.mtimeMs, stats.ctimeMs) > maxAgeMs)
        await rm(path, { force: true }).catch(() => undefined);
    }),
  );
}

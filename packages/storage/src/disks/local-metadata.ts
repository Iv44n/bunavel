import type { Stats } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** What a LocalDisk records per key beside the file: what `stat()` reports, and the file it describes. */
export interface LocalMeta {
  type: string;
  /** MD5 of the content in quotes, as S3 reports a single-part upload's ETag. */
  etag: string;
  /** The file this describes: a mismatch means it was replaced outside the disk. */
  size: number;
  mtimeMs: number;
  ino: number;
}

const isMeta = (value: unknown): value is LocalMeta => {
  const m = value as Partial<LocalMeta> | null;

  return (
    typeof m?.type === 'string' &&
    typeof m.etag === 'string' &&
    typeof m.size === 'number' &&
    typeof m.mtimeMs === 'number' &&
    typeof m.ino === 'number'
  );
};

/**
 * The metadata store of a LocalDisk: one small JSON file per key under
 * `<root>/.bunavel/meta`, named by a hash of the key (so a long key fits the 255-byte name
 * limit, and `a` and `a/b` can both have one). Written atomically, like the files.
 */
export class LocalMetadata {
  private readonly dir: string;

  constructor(
    internal: string,
    private readonly tmp: string,
  ) {
    this.dir = join(internal, 'meta');
  }

  /** The metadata for `key` when it still describes `stats` (the file now there). */
  async read(key: string, stats: Stats): Promise<LocalMeta | undefined> {
    const meta: unknown = await Bun.file(this.pathOf(key))
      .json()
      .catch(() => undefined);

    return isMeta(meta) &&
      meta.size === stats.size &&
      meta.mtimeMs === stats.mtimeMs &&
      meta.ino === stats.ino
      ? meta
      : undefined;
  }

  async write(key: string, meta: LocalMeta): Promise<void> {
    const path = this.pathOf(key);
    const tmp = join(this.tmp, `${crypto.randomUUID()}.json`);

    try {
      await Bun.write(tmp, JSON.stringify(meta));
      await mkdir(join(path, '..'), { recursive: true });
      await rename(tmp, path);
    } catch (error) {
      await rm(tmp, { force: true });

      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }

  private pathOf(key: string): string {
    const hash = new Bun.CryptoHasher('sha256').update(key).digest('hex');

    return join(this.dir, hash.slice(0, 2), `${hash}.json`);
  }
}

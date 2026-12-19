import { chmod, writeFile } from 'node:fs/promises';

/** chmod() before the first write: no file yet is fine. */
const ignoreMissing = (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error;
};

/**
 * The input history file: one entry per line, oldest first, so it reads (and greps) in order.
 * node:readline keeps the history newest first; load() and save() turn it around. Written
 * owner-only, since what is typed may hold secrets.
 */
export class ReplHistory {
  private writing: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly file: string,
    readonly size: number,
    /** Newest first, as readline's `history` option takes it. */
    readonly entries: readonly string[],
  ) {}

  /** The file's last `size` entries; none when it doesn't exist yet. */
  static async load(file: string, size: number): Promise<ReplHistory> {
    const handle = Bun.file(file);
    const text = (await handle.exists()) ? await handle.text() : '';
    const lines = text.split('\n').filter((l) => l.trim() !== '');

    return new ReplHistory(file, size, lines.slice(-size).reverse());
  }

  /** Replaces the file with `entries` (newest first, as readline's 'history' event gives them). */
  save(entries: readonly string[]): void {
    const text = `${entries.slice(0, this.size).toReversed().join('\n')}\n`;

    // Chained, so writes land in order; a failed write (a read-only folder) only loses history.
    // node:fs, not Bun.write: Bun 1.5 ignores Bun.write's `mode` (probed, though documented).
    // chmod first, so a file made before with wider permissions is never written as it is; a
    // new one is created owner-only by `mode`.
    this.writing = this.writing
      .then(() => chmod(this.file, 0o600).catch(ignoreMissing))
      .then(() => writeFile(this.file, text, { mode: 0o600 }))
      .catch(() => {});
  }

  /** Waits for the writes save() started. */
  async flush(): Promise<void> {
    await this.writing;
  }
}

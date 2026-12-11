import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { dirname, relative, sep } from 'node:path';
import { applyChanges, type FileChange } from './commit';
import { unifiedDiff } from './diff';
import { c, CliError, log } from './logger';

type Change = FileChange;

/**
 * Pending file changes. Generators write here; `commit()` applies them, or `--dry-run` prints them
 * (with diffs for updated files) and writes nothing. All paths are absolute.
 */
export class Tree {
  private readonly changes = new Map<string, Change>();
  private readonly moves: { from: string; to: string }[] = [];

  constructor(
    readonly root: string,
    private readonly options: { journal?: string } = {},
  ) {}

  /** The path a pending file would be read from on disk, following pending moves. */
  private source(path: string): string {
    for (const { from, to } of this.moves) {
      if (path === to || path.startsWith(to + sep)) return from + path.slice(to.length);

      if (path === from || path.startsWith(from + sep)) return '\0moved';
    }

    return path;
  }

  exists(path: string): boolean {
    if (this.changes.has(path)) return true;

    const src = this.source(path);

    return src !== '\0moved' && existsSync(src);
  }

  isDirectory(path: string): boolean {
    const src = this.source(path);

    return src !== '\0moved' && existsSync(src) && statSync(src).isDirectory();
  }

  async read(path: string): Promise<string | undefined> {
    const change = this.changes.get(path);

    if (change) return change.content;

    const src = this.source(path);

    if (src === '\0moved' || !existsSync(src) || statSync(src).isDirectory()) return undefined;

    return Bun.file(src).text();
  }

  /** Adds a new file. Refuses to overwrite one on disk or already pending. */
  create(path: string, content: string): void {
    if (this.exists(path)) throw new CliError(`${this.rel(path)} already exists.`);

    this.changes.set(path, { kind: 'create', path, content });
  }

  /** Replaces a file's content (on disk or pending). */
  async overwrite(path: string, content: string): Promise<void> {
    const pending = this.changes.get(path);

    if (pending) {
      pending.content = content;

      return;
    }

    const before = await this.read(path);

    if (before === undefined) this.changes.set(path, { kind: 'create', path, content });
    else if (before !== content) this.changes.set(path, { kind: 'update', path, content, before });
  }

  /** Moves a file or folder (applied before any file is written). */
  move(from: string, to: string): void {
    if (!this.exists(from)) throw new CliError(`${this.rel(from)} doesn't exist.`);

    if (this.exists(to)) throw new CliError(`${this.rel(to)} already exists.`);

    this.moves.push({ from, to });
  }

  rel(path: string): string {
    return relative(this.root, path) || '.';
  }

  get empty(): boolean {
    return this.changes.size === 0 && this.moves.length === 0;
  }

  /** Paths of files created or updated, for tests and summaries. */
  files(): string[] {
    return [...this.changes.keys()];
  }

  /** Prints `CREATE`/`UPDATE`/`MOVE` lines; with `diffs`, a unified diff for every updated file. */
  report({ diffs = false } = {}): void {
    for (const { from, to } of this.moves) {
      log.info(`${c.blue('MOVE')}   ${this.rel(from)} → ${this.rel(to)}`);
    }

    for (const change of [...this.changes.values()].sort((a, b) => a.path.localeCompare(b.path))) {
      const bytes = Buffer.byteLength(change.content);
      const label = change.kind === 'create' ? c.green('CREATE') : c.yellow('UPDATE');

      log.info(`${label} ${this.rel(change.path)} (${bytes} bytes)`);
    }

    if (!diffs) return;

    for (const change of this.changes.values()) {
      if (change.kind !== 'update') continue;

      const diff = unifiedDiff(this.rel(change.path), change.before, change.content);

      log.info(
        diff
          .split('\n')
          .map((l) => (l.startsWith('+') ? c.green(l) : l.startsWith('-') ? c.red(l) : l))
          .join('\n'),
      );
    }
  }

  /**
   * Applies every change, all or nothing. First it checks that every file and folder it will
   * touch is writable, so a read-only tsconfig.json fails before anything moves. Then it moves,
   * writes each file to a temporary sibling and renames it into place, holding Ctrl-C until it's
   * done. If anything fails, every step already taken is undone and a CliError says what failed.
   * With a `journal` path, a run killed midway can be undone by the next (`recoverInterrupted`).
   */
  async commit(): Promise<void> {
    this.preflight();
    await applyChanges({
      moves: this.moves,
      changes: [...this.changes.values()],
      place: (temp, path) => this.place(temp, path),
      journal: this.options.journal,
      root: this.root,
    });
  }

  /** Renames a written temp file over its target (a seam for tests). */
  protected async place(temp: string, path: string): Promise<void> {
    await rename(temp, path);
  }

  /** Throws, before anything changes, if a target or the folder it goes in isn't writable. */
  private preflight(): void {
    const problems = new Set<string>();

    const writable = (path: string, what: string) => {
      try {
        accessSync(path, constants.W_OK);
      } catch {
        problems.add(`${this.rel(path)} (${what}) isn't writable`);
      }
    };

    const nearestDir = (path: string) => {
      let d = path;

      while (!existsSync(d)) d = dirname(d);

      if (!statSync(d).isDirectory()) problems.add(`${this.rel(d)} is a file, not a folder`);

      return d;
    };

    for (const { from, to } of this.moves) {
      writable(dirname(from), 'folder');
      writable(nearestDir(dirname(to)), 'folder');
    }

    for (const change of this.changes.values()) {
      // Files under a pending move are checked through the move's folders above.
      if (this.source(change.path) !== change.path) continue;

      if (change.kind === 'update') {
        // A symlink's target is what gets written, next to the file it points at.
        const real = realpathSync(change.path);

        writable(real, 'file');
        writable(dirname(real), 'folder');
      } else {
        writable(nearestDir(dirname(change.path)), 'folder');
      }
    }

    if (problems.size) throw new CliError(`Nothing was changed: ${[...problems].join('; ')}.`);
  }
}

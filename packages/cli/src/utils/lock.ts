import {
  closeSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliError } from './logger';

/** A lock older than this is stale whoever holds it: no generate run takes this long. */
export const LOCK_STALE_MS = 60_000;
/** An empty lock file (its holder died between creating and writing it) is stale after this. */
const EMPTY_STALE_MS = 5_000;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** A per-workspace file in the OS temp folder, keyed on the workspace's real path. */
export function stateFile(root: string, suffix: string): string {
  let real = root;

  try {
    real = realpathSync(root);
  } catch {
    // not created yet
  }

  return join(tmpdir(), `bunavel-${Bun.hash(real).toString(16)}.${suffix}`);
}

/** Creates `file` exclusively with `content`; false if it exists. */
function createExclusive(file: string, content: string): boolean {
  try {
    const fd = openSync(file, 'wx');

    writeSync(fd, content);
    closeSync(fd);

    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;

    throw error;
  }
}

/** The lock's owner and age, or undefined if it's gone. */
function inspect(file: string): { owner: number; ageMs: number; ino: number } | undefined {
  try {
    const stat = statSync(file);
    const text = readFileSync(file, 'utf8');

    return { owner: text ? Number(text) : 0, ageMs: Date.now() - stat.mtimeMs, ino: stat.ino };
  } catch {
    return undefined;
  }
}

const isStale = (s: { owner: number; ageMs: number }) =>
  s.ageMs > LOCK_STALE_MS || (s.owner > 0 ? !alive(s.owner) : s.ageMs > EMPTY_STALE_MS);

/**
 * Removes a stale lock, guarded by a second exclusive file so two processes can't both decide
 * it's stale and one then delete the fresh lock the other just took.
 */
function steal(file: string, seen: { ino: number }): void {
  const guard = `${file}.steal`;

  if (!createExclusive(guard, String(process.pid))) {
    const g = inspect(guard);

    if (g && isStale(g)) rmSync(guard, { force: true });

    return;
  }

  try {
    const now = inspect(file);

    if (now && now.ino === seen.ino && isStale(now)) rmSync(file, { force: true });
  } finally {
    rmSync(guard, { force: true });
  }
}

/**
 * Runs `fn` holding a per-workspace lock, so concurrent `bunavel generate` runs (scripts, editor
 * tasks, agents) don't overwrite each other's edits. The lock is a file in the OS temp folder,
 * created exclusively and holding the owner's pid; a lock whose owner is gone, or older than
 * {@link LOCK_STALE_MS}, is taken over.
 */
export async function withLock<T>(root: string, fn: () => Promise<T>, timeoutMs = 30_000) {
  const file = stateFile(root, 'lock');
  const deadline = Date.now() + timeoutMs;

  while (!createExclusive(file, String(process.pid))) {
    const state = inspect(file);

    if (!state) continue; // released meanwhile

    if (Date.now() > deadline) {
      throw new CliError(
        `Another bunavel command (pid ${state.owner || '?'}) holds ${file}; try again.`,
      );
    }

    // Checked after the deadline, so a lock that keeps going stale can't hold us here forever.
    if (isStale(state)) {
      steal(file, state);
      await Bun.sleep(1);
      continue;
    }

    await Bun.sleep(10 + Math.random() * 20);
  }

  try {
    return await fn();
  } finally {
    // Only our own lock: a run that outlived LOCK_STALE_MS may have lost it to another.
    if (inspect(file)?.owner === process.pid) rmSync(file, { force: true });
  }
}

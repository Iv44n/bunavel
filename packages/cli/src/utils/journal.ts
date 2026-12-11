import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { rename, rmdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

/**
 * One step of a commit, recorded before it's taken (`done: false`) and again after. Creates and
 * updates carry a hash of what the commit wrote, so recovery only touches files still exactly
 * as the commit left them.
 */
export type Step =
  | { kind: 'move'; from: string; to: string; done: boolean }
  | { kind: 'mkdir'; dir: string; done: boolean }
  | { kind: 'create'; path: string; hash: string; done: boolean }
  | {
      kind: 'update';
      /** The file written: a symlink's target. */
      path: string;
      /** The symlink in the workspace it was written through, if any. */
      link?: string;
      before: string;
      hash: string;
      done: boolean;
    };

/** Written while a commit runs, so a run killed midway (SIGKILL, power loss) can be undone. */
export interface Journal {
  version: 1;
  pid: number;
  createdAt: number;
  /** The workspace's real path and identity (inode, birth time): a recreated folder differs. */
  root: string;
  rootIno: number;
  rootBirth: number;
  /** Moves plus file changes planned: all of them done means the commit finished. */
  total: number;
  temps: string[];
  steps: Step[];
}

/** A journal older than this is reported, not acted on: the files may have been reworked since. */
export const JOURNAL_MAX_AGE_MS = 10 * 60_000;

export const contentHash = (content: string | Buffer) => Bun.hash(content).toString(16);

const fileHash = (path: string) => {
  try {
    return statSync(path).isFile() ? contentHash(readFileSync(path)) : undefined;
  } catch {
    return undefined;
  }
};

export function workspaceIdentity(root: string) {
  const real = realpathSync(root);
  const stat = statSync(real);

  return { root: real, rootIno: stat.ino, rootBirth: stat.birthtimeMs };
}

/**
 * Undoes steps, newest first, but only where the disk still shows exactly what the commit did:
 * a created or updated file whose content hash still matches, a move whose destination exists
 * and source doesn't, an empty folder it made. Anything else is left alone and returned, with
 * the reason, for the user to look at.
 */
export async function undoSteps(steps: Step[], root?: string): Promise<string[]> {
  const kept: string[] = [];
  const inside = (p: string) => !root || p === root || p.startsWith(root + sep);
  const show = (p: string) => (root ? relative(root, p) || '.' : p);

  for (const step of [...steps].reverse()) {
    const paths =
      step.kind === 'move' ? [step.from, step.to] : [step.kind === 'mkdir' ? step.dir : step.path];

    if (!paths.every(inside)) {
      // Written through a symlink in the workspace to a file outside it: restore only while the
      // link still points there and the file is still exactly what was written.
      const viaLink = step.kind === 'update' && step.link !== undefined && inside(step.link);

      if (!viaLink || !restoreThroughLink(step)) {
        kept.push(
          viaLink
            ? `${show(step.link!)} (written through a symlink to ${step.path}; restore by hand)`
            : `${paths.join(' → ')} (outside the workspace)`,
        );
      }

      continue;
    }

    try {
      if (step.kind === 'move') {
        if (existsSync(step.to) && !existsSync(step.from)) await rename(step.to, step.from);
        else if (step.done) kept.push(`${show(step.to)} (not moved back: it changed since)`);
      } else if (step.kind === 'mkdir') {
        if (existsSync(step.dir) && readdirSync(step.dir).length === 0) await rmdir(step.dir);
      } else {
        const now = fileHash(step.path);

        if (now === undefined) {
          if (step.kind === 'update' && step.done) kept.push(`${show(step.path)} (gone)`);
        } else if (now === step.hash) {
          if (step.kind === 'create') rmSync(step.path);
          else await Bun.write(step.path, step.before);
        } else if (step.done || (step.kind === 'update' && now !== contentHash(step.before))) {
          kept.push(`${show(step.path)} (edited since)`);
        }
      }
    } catch (error) {
      kept.push(`${show(paths.at(-1)!)} (${(error as Error).message})`);
    }
  }

  return kept;
}

function restoreThroughLink(step: Step): boolean {
  if (step.kind !== 'update' || !step.link) return false;

  try {
    if (realpathSync(step.link) !== step.path || fileHash(step.path) !== step.hash) return false;

    writeFileSync(step.path, step.before);

    return true;
  } catch {
    return false;
  }
}

/** Leftover temp files of a commit under `root` (node_modules and .git skipped). */
function strayTemps(root: string): string[] {
  const found: string[] = [];

  const walk = (dir: string) => {
    let entries: Dirent[];

    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const e of entries) {
      const path = join(dir, e.name);

      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '.git') walk(path);
      } else if (/\.bunavel-\d+\.tmp$/.test(e.name)) {
        found.push(path);
      }
    }
  };

  walk(root);

  return found;
}

function isJournal(value: unknown): value is Journal {
  if (typeof value !== 'object' || value === null) return false;

  const j = value as Record<string, unknown>;

  const step = (s: unknown) => {
    if (typeof s !== 'object' || s === null) return false;

    const x = s as Record<string, unknown>;
    const str = (k: string) => typeof x[k] === 'string';

    if (typeof x.done !== 'boolean') return false;

    if (x.kind === 'move') return str('from') && str('to');

    if (x.kind === 'mkdir') return str('dir');

    if (x.kind === 'create') return str('path') && str('hash');

    if (x.kind === 'update') {
      return str('path') && str('hash') && str('before') && (x.link === undefined || str('link'));
    }

    return false;
  };

  return (
    j.version === 1 &&
    typeof j.pid === 'number' &&
    typeof j.createdAt === 'number' &&
    typeof j.root === 'string' &&
    typeof j.rootIno === 'number' &&
    typeof j.rootBirth === 'number' &&
    typeof j.total === 'number' &&
    Array.isArray(j.temps) &&
    j.temps.every((t) => typeof t === 'string') &&
    Array.isArray(j.steps) &&
    j.steps.every(step)
  );
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const PREFIX = 'A previous bunavel run was interrupted while writing';

/**
 * Deals with a commit that was killed midway (its journal is left and its process is gone).
 * Only for the same workspace folder (same real path, inode and birth time), and only for a
 * recent journal: an old one is reported, not acted on. Undo is verified step by step (see
 * {@link undoSteps}). Returns a warning for the user, or undefined when there was nothing to do.
 */
export async function recoverInterrupted(file: string, root: string): Promise<string | undefined> {
  if (!existsSync(file)) return undefined;

  let state: unknown;

  try {
    state = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    state = undefined;
  }

  if (!isJournal(state)) {
    rmSync(file, { force: true });
    rmSync(`${file}.tmp`, { force: true });
    const temps = strayTemps(realpathSync(root));

    for (const t of temps) rmSync(t, { force: true });

    const removed = temps.length
      ? ` Removed leftover temp files: ${temps.map((t) => relative(root, t)).join(', ')}.`
      : '';

    return `Removed a corrupt bunavel journal (${file}); nothing was undone.${removed} A bunavel run may have been cut short: check the project's files (git status).`;
  }

  if (alive(state.pid)) return undefined;

  rmSync(`${file}.tmp`, { force: true });
  const id = workspaceIdentity(root);

  if (id.root !== state.root || id.rootIno !== state.rootIno || id.rootBirth !== state.rootBirth) {
    rmSync(file, { force: true });

    return undefined; // a different folder at the same path: not ours to touch
  }

  for (const temp of state.temps) {
    if (temp.startsWith(state.root + sep)) rmSync(temp, { force: true });
  }

  const touched = state.steps.filter((s) => s.kind !== 'mkdir');

  // Every planned step done: the commit finished and only removing the journal was cut short.
  if (touched.filter((s) => s.done).length === state.total) {
    rmSync(file, { force: true });

    return undefined;
  }

  if (Date.now() - state.createdAt > JOURNAL_MAX_AGE_MS) {
    rmSync(file, { force: true });

    if (touched.length === 0) return undefined;

    const list = touched.map((s) => relative(state.root, s.kind === 'move' ? s.to : s.path));

    return `${PREFIX} over 10 minutes ago, so nothing was undone. Check: ${list.join(', ')}.`;
  }

  const kept = await undoSteps(state.steps, state.root);

  rmSync(file, { force: true });

  if (touched.length === 0 && kept.length === 0) return undefined;

  return kept.length
    ? `${PREFIX}; its steps were undone except where files changed since: ${kept.join('; ')}.`
    : `${PREFIX}; its ${touched.length} step(s) were undone.`;
}

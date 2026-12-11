import { existsSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { contentHash, undoSteps, workspaceIdentity, type Journal, type Step } from './journal';
import { CliError } from './logger';

export { recoverInterrupted } from './journal';

export type FileChange =
  | { kind: 'create'; path: string; content: string }
  | { kind: 'update'; path: string; content: string; before: string };

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** A file to be created showed up after the tree was built: refuse rather than overwrite it. */
class AppearedError extends Error {}

/**
 * Holds SIGINT, SIGTERM and SIGHUP while files are being written, so Ctrl-C can't stop a commit
 * halfway. On release, the first signal received is raised again with its usual effect.
 */
function deferSignals(): () => void {
  let received: NodeJS.Signals | undefined;

  const hold = (signal: NodeJS.Signals) => {
    received ??= signal;
  };

  for (const s of SIGNALS) process.on(s, hold);

  return () => {
    for (const s of SIGNALS) process.off(s, hold);

    if (received) process.kill(process.pid, received);
  };
}

/**
 * Applies moves, then file changes, all or nothing: each file is written to a temporary sibling
 * of its real path (a symlink stays a symlink, the file it points at is updated) and renamed into
 * place. On an error every step is undone and a CliError thrown.
 *
 * With `journal`, each step is recorded before it's taken (write-ahead) and marked done after,
 * with a hash of what was written, for `recoverInterrupted` after a SIGKILL. The journal is
 * removed as soon as the commit has finished or been fully undone, before a held signal is
 * raised again, so a completed commit is never mistaken for an interrupted one.
 */
export async function applyChanges(options: {
  moves: { from: string; to: string }[];
  changes: FileChange[];
  place: (temp: string, path: string) => Promise<void>;
  journal?: string;
  root: string;
}): Promise<void> {
  const steps: Step[] = [];
  const temps: string[] = [];
  const journal: Journal | undefined = options.journal
    ? {
        version: 1,
        pid: process.pid,
        createdAt: Date.now(),
        ...workspaceIdentity(options.root),
        total: options.moves.length + options.changes.length,
        temps,
        steps,
      }
    : undefined;

  /** Written to a sibling and renamed into place, so a kill mid-write never leaves half a journal. */
  const record = () => {
    if (!journal) return;

    const tmp = `${options.journal}.tmp`;

    writeFileSync(tmp, JSON.stringify(journal));
    renameSync(tmp, options.journal!);
  };

  const dropJournal = () => {
    if (options.journal) rmSync(options.journal, { force: true });
  };

  /** Write-ahead: the step is on disk before it happens, then marked done. */
  const step = async (s: Step, run: () => Promise<unknown>) => {
    steps.push(s);
    record();
    await run();
    s.done = true;
    record();
  };

  const mkdirs = async (dir: string) => {
    const missing: string[] = [];

    for (let d = dir; !existsSync(d); d = dirname(d)) missing.push(d);

    for (const d of missing.reverse())
      await step({ kind: 'mkdir', dir: d, done: false }, () => mkdir(d));
  };

  const release = deferSignals();

  try {
    record();

    for (const { from, to } of options.moves) {
      await mkdirs(dirname(to));
      await step({ kind: 'move', from, to, done: false }, () => rename(from, to));
    }

    const placed: { temp: string; target: string; change: FileChange }[] = [];

    for (const change of options.changes) {
      const target = change.kind === 'update' ? realpathSync(change.path) : change.path;

      await mkdirs(dirname(target));
      const temp = `${target}.bunavel-${process.pid}.tmp`;

      temps.push(temp);
      record();
      await Bun.write(temp, change.content);

      if (change.kind === 'update') await chmod(temp, statSync(target).mode & 0o7777);

      placed.push({ temp, target, change });
    }

    for (const { temp, target, change } of placed) {
      if (change.kind === 'create' && existsSync(target)) {
        throw new AppearedError(`${relative(options.root, target)} appeared meanwhile`);
      }

      const hash = contentHash(change.content);
      const s: Step =
        change.kind === 'update'
          ? {
              kind: 'update',
              path: target,
              before: change.before,
              hash,
              done: false,
              // Through a symlink: the link is what's in the workspace, the target may not be.
              ...(target !== change.path && { link: change.path }),
            }
          : { kind: 'create', path: target, hash, done: false };

      await step(s, () => options.place(temp, target));
    }

    dropJournal();
  } catch (error) {
    for (const temp of temps) await rm(temp, { force: true }).catch(() => {});

    const kept = await undoSteps(steps);

    if (kept.length === 0) dropJournal();

    const reason = (error as Error).message;

    if (error instanceof AppearedError && kept.length === 0) {
      throw new CliError(`${reason}; nothing was changed`);
    }

    throw new CliError(
      kept.length
        ? `Writing failed (${reason}), and these couldn't be undone: ${kept.join('; ')}`
        : `Writing failed, so nothing was changed: ${reason}`,
    );
  } finally {
    release();
  }
}

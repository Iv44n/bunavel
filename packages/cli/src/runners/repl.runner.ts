// Run by `bunavel repl` as `bun <this file> <module file>`, in the app's folder: imports the
// file, finds the root module it exports and opens the REPL on it. A `repl.ts` is run directly
// instead, since it starts the REPL itself.
import { dirname } from 'node:path';
import type { Class } from '@bunavel/core';
import { findRootModule } from '../utils/find-root-module';

type ReplEntry = typeof import('@bunavel/http/repl');

/** `bunavel/repl` as seen from `dir`, or undefined when it doesn't resolve there. */
function resolveFrom(dir: string): string | undefined {
  try {
    return Bun.resolveSync('bunavel/repl', dir);
  } catch {
    return undefined;
  }
}

/**
 * The app's own `bunavel/repl`, so the REPL and the app share one copy of the framework: as
 * the module file's folder resolves it (a monorepo app with its own install), else the project
 * root, else the CLI's when neither can (a monorepo that links the packages itself).
 */
async function loadRepl(file: string): Promise<ReplEntry> {
  const path = resolveFrom(dirname(file)) ?? resolveFrom(process.cwd());

  return path ? ((await import(path)) as ReplEntry) : import('@bunavel/http/repl');
}

/** Prints a usage problem (no stack: it isn't a bug) and exits 1. */
function fail(message: string): never {
  console.error(`bunavel repl: ${message}`);
  process.exit(1);
}

function rootOf(exports: Record<string, unknown>, file: string): Class {
  try {
    return findRootModule(exports, file);
  } catch (error) {
    return fail((error as Error).message);
  }
}

const file = process.argv[2] ?? fail('no module file given');
// An error while importing the file or booting the app is thrown as it is, with its stack.
const exports = (await import(file)) as Record<string, unknown>;
const { repl } = await loadRepl(file);

await repl(rootOf(exports, file));
// Stdin can keep the process alive after the session; the app has closed by now.
process.exit(0);

// Run by `bunavel routes` as `bun <this file> <module file> <out file> <src dir> [--check]`, in
// the app's folder: boots the root module the file exports (without a server), writes the typed
// client's route map, or with --check only compares it, then closes the app.
import { dirname, relative } from 'node:path';
import type { Class } from '@bunavel/core';
import { findRootModule } from '../utils/find-root-module';

type Http = typeof import('@bunavel/http');
type Generate = typeof import('@bunavel/client/generate');

/** A bunavel entry as seen from `dir`, else from the project root; undefined when neither has it. */
function resolveFrom(entry: string, dir: string): string | undefined {
  for (const from of [dir, process.cwd()]) {
    try {
      return Bun.resolveSync(entry, from);
    } catch {
      // try the next folder
    }
  }

  return undefined;
}

/** The app's own copy of an entry, so the routes are read with the classes the app uses. */
async function load<T>(entry: string, fallback: () => Promise<T>, dir: string): Promise<T> {
  const path = resolveFrom(entry, dir);

  return path ? ((await import(path)) as T) : fallback();
}

function fail(message: string): never {
  console.error(`bunavel routes: ${message}`);
  process.exit(1);
}

const [file, outFile, srcDir] = process.argv.slice(2);
const check = process.argv.includes('--check');

if (!file || !outFile || !srcDir) fail('usage: routes.runner <module file> <out file> <src dir>');

const dir = dirname(file);
const exports = (await import(file)) as Record<string, unknown>;
let root: Class;

try {
  root = findRootModule(exports, file);
} catch (error) {
  fail((error as Error).message);
}

const { Bunavel } = await load<Http>('bunavel', () => import('@bunavel/http'), dir);
const generate = await load<Generate>(
  'bunavel/client/generate',
  () => import('@bunavel/client/generate'),
  dir,
);
const app = await Bunavel.create(root);
const out = relative(process.cwd(), outFile);
let code = 0;

/** Routes set up in main.ts (versioning, a prefix) aren't there when the module boots alone. */
const SETUP_HINT =
  'bunavel routes reads the module as it is, before main.ts sets the app up. Write the map ' +
  'from a script that sets the app up first and calls writeRouteTypes() from ' +
  'bunavel/client/generate: see the typed client docs.';

try {
  const options = { outFile, srcDir };
  const result = check
    ? await generate.routeTypes(app, options)
    : await generate.writeRouteTypes(app, options);
  const count = result.source.split('\n').filter((l) => l.startsWith("  '")).length;

  for (const reason of result.skipped) console.error(`  skipped ${reason}`);

  if (check && result.changed) {
    console.error(`${out} is out of date: run bunavel routes`);
    code = 1;
  } else if (check) console.log(`${out} is up to date (${count} routes)`);
  else
    console.log(
      result.changed ? `Wrote ${out} (${count} routes)` : `${out} is up to date (${count} routes)`,
    );
} catch (error) {
  const message = (error as Error)?.message ?? '';

  if (!/versioning is off/.test(message)) throw error;

  console.error(`bunavel routes: ${message}\n${SETUP_HINT}`);
  code = 1;
} finally {
  await app.close();
}

process.exit(code);

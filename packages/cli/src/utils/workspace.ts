import { join } from 'node:path';
import { renderConfig } from '../config/write-config';
import type { BunavelConfig, LoadedConfig } from '../interfaces/config.interface';
import { CliError, log } from './logger';
import { tokenize } from './ts-scanner';
import type { Tree } from './tree';

type Json = Record<string, unknown>;

/** Files read with comments, per tree: rewriting them drops the comments, so `writeJson` warns. */
const commented = new WeakMap<Tree, Set<string>>();

/** Reads a JSON file from the tree. tsconfig files may have comments and trailing commas: JSON5. */
export async function readJson(tree: Tree, path: string): Promise<Json | undefined> {
  const text = await tree.read(path);

  if (text === undefined) return undefined;

  if (hasComments(text)) {
    if (!commented.has(tree)) commented.set(tree, new Set());

    commented.get(tree)!.add(path);
  }

  try {
    return Bun.JSON5.parse(text) as Json;
  } catch (error) {
    throw new CliError(`${tree.rel(path)} is not valid JSON: ${(error as Error).message}`);
  }
}

export async function writeJson(tree: Tree, path: string, value: unknown): Promise<void> {
  const set = commented.get(tree);

  if (set?.delete(path)) log.warn(`${tree.rel(path)} has comments; rewriting it drops them.`);

  await tree.overwrite(path, JSON.stringify(value, null, 2) + '\n');
}

function hasComments(text: string): boolean {
  try {
    return tokenize(text).some((t) => t.kind === 'comment');
  } catch {
    return false;
  }
}

/** Queues the config file update (TS edited in place when it's plain data, JSON re-serialized). */
export async function writeConfig(
  tree: Tree,
  loaded: LoadedConfig,
  config: BunavelConfig,
): Promise<void> {
  const { file, content } = await renderConfig(loaded, config);

  await tree.overwrite(file, content);
}

/** Adds `glob` to the root package.json `workspaces` and `dependencies[name] = workspace:*`. */
export async function addWorkspacePackage(
  tree: Tree,
  root: string,
  glob: string,
  name: string,
): Promise<void> {
  const path = join(root, 'package.json');
  const pkg = (await readJson(tree, path)) ?? {};
  const workspaces = pkg.workspaces;

  if (workspaces !== undefined && !Array.isArray(workspaces)) {
    throw new CliError(
      `package.json "workspaces" is an object; add "${glob}" to its packages yourself.`,
    );
  }

  const list = (workspaces as string[] | undefined) ?? [];

  if (!list.includes(glob)) pkg.workspaces = [...list, glob];

  pkg.dependencies = { ...(pkg.dependencies as Json | undefined), [name]: 'workspace:*' };
  await writeJson(tree, path, pkg);
}

/** Adds `paths` entries to the root tsconfig, so `import '@app/x'` type-checks and resolves at runtime. */
export async function addTsconfigPaths(
  tree: Tree,
  root: string,
  entries: Record<string, string[]>,
): Promise<void> {
  const path = join(root, 'tsconfig.json');
  const tsconfig = await readJson(tree, path);

  if (!tsconfig) throw new CliError('No tsconfig.json at the workspace root.');

  const options = (tsconfig.compilerOptions as Json | undefined) ?? {};

  options.paths = { ...(options.paths as Json | undefined), ...entries };
  tsconfig.compilerOptions = options;
  await writeJson(tree, path, tsconfig);
}

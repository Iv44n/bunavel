import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface PackageInfo {
  name: string;
  version: string;
  dir: string;
  json: PackageJson;
}

export interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  /**
   * bunavel's own field. `staticPeers`: optional peers the package loads at startup, so it
   * can't load without them (`@bunavel/queue`: bullmq and ioredis). `modules`: in the published
   * `bunavel`, which carries the `@bunavel/*` packages inside, the same for each of them, by
   * main entry file relative to the package (see {@link PackedModule}).
   */
  bunavel?: { staticPeers?: string[]; modules?: Record<string, PackedModule> };
}

/** A package carried inside the published `bunavel` that can't load without some peers. */
export interface PackedModule {
  /** The optional peers it imports as it loads. */
  staticPeers: string[];
  /** The public entry that loads it (`bunavel/queue`), to leave external in its place. */
  entry: string;
}

export function readPackageJson(dir: string): PackageJson | undefined {
  const file = join(dir, 'package.json');

  if (!existsSync(file)) return undefined;

  try {
    return JSON.parse(readFileSync(file, 'utf8')) as PackageJson;
  } catch {
    return undefined;
  }
}

/**
 * The folder of package `name` as seen from `from`, by resolving its entry with Bun's resolver
 * and walking up to its package.json (a `name/package.json` lookup fails when `exports` hides it).
 */
export function findPackage(name: string, from: string): PackageInfo | undefined {
  let entry: string;

  try {
    entry = Bun.resolveSync(name, from);
  } catch {
    return undefined;
  }

  for (let dir = dirname(entry); dirname(dir) !== dir; dir = dirname(dir)) {
    const json = readPackageJson(dir);

    if (json?.name === name) return { name, version: json.version ?? '?', dir, json };
  }

  return undefined;
}

/** Can `spec` be imported from `from`? */
export function resolves(spec: string, from: string): boolean {
  try {
    Bun.resolveSync(spec, from);

    return true;
  } catch {
    return false;
  }
}

/**
 * Every bunavel package the project can import: `bunavel` and its `@bunavel/*` dependencies,
 * plus `@bunavel/*` packages the project depends on directly.
 */
export function bunavelPackages(root: string): PackageInfo[] {
  const found = new Map<string, PackageInfo>();

  const add = (name: string, from: string) => {
    if (found.has(name)) return;

    const info = findPackage(name, from);

    if (!info) return;

    found.set(name, info);

    for (const dep of Object.keys(info.json.dependencies ?? {})) {
      if (dep.startsWith('@bunavel/')) add(dep, info.dir);
    }
  };

  add('bunavel', root);
  const pkg = readPackageJson(root);

  for (const dep of Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies })) {
    if (dep.startsWith('@bunavel/')) add(dep, root);
  }

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

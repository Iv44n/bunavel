import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INTERNAL_DIR, SCOPE } from '../pack.constants';

export interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  files?: string[];
  exports?: Record<string, unknown>;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  bunavel?: {
    staticPeers?: string[];
    modules?: Record<string, { staticPeers: string[]; entry: string }>;
  };
  [field: string]: unknown;
}

/** A workspace package and where its `src/` goes in the published package. */
export interface WorkspacePackage {
  name: string;
  /** Its folder in the repo. */
  dir: string;
  manifest: Manifest;
  /** Its `src/` in the output, relative to the output root: `src/internal/mail`, or `src` for bunavel. */
  outSrc: string;
}

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
}

/** `bunavel` and every `@bunavel/*` workspace package, checked to ship only `src/`. */
export function workspacePackages(repo: string): {
  root: WorkspacePackage;
  internal: Map<string, WorkspacePackage>;
} {
  const internal = new Map<string, WorkspacePackage>();
  let root: WorkspacePackage | undefined;

  // Sorted: readdir's order differs between file systems.
  const entries = readdirSync(join(repo, 'packages'), { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const dir = join(repo, 'packages', entry.name);
    const manifest = readManifest(dir);
    const extra = (manifest.files ?? []).filter(
      (f) => !['src', 'README.md', 'LICENSE'].includes(f),
    );

    if (extra.length)
      throw new Error(`${manifest.name} ships ${extra.join(', ')}: the assembly copies only src/`);

    if (manifest.name === 'bunavel') {
      root = { name: manifest.name, dir, manifest, outSrc: 'src' };
      continue;
    }

    if (!manifest.name.startsWith(SCOPE))
      throw new Error(`packages/${entry.name} is named ${manifest.name}, not ${SCOPE}<name>`);

    const short = manifest.name.slice(SCOPE.length);

    internal.set(manifest.name, {
      name: manifest.name,
      dir,
      manifest,
      outSrc: `${INTERNAL_DIR}/${short}`,
    });
  }

  if (!root) throw new Error('packages/bunavel is missing');

  return { root, internal };
}

/**
 * The output file, relative to the output root, that `@bunavel/<name>[/<subpath>]` loads,
 * from the package's `exports`. Throws for a package or subpath that doesn't exist.
 */
export function exportTarget(spec: string, internal: Map<string, WorkspacePackage>): string {
  const parts = spec.split('/');
  const name = parts.slice(0, 2).join('/');
  const pkg = internal.get(name);

  if (!pkg) throw new Error(`no workspace package ${name}`);

  const key = parts.length > 2 ? `./${parts.slice(2).join('/')}` : '.';
  const target = pkg.manifest.exports?.[key];

  if (typeof target !== 'string')
    throw new Error(
      `${name} has no string export "${key}" (exports: ${JSON.stringify(pkg.manifest.exports)})`,
    );

  if (!target.startsWith('./src/'))
    throw new Error(`${name} export "${key}" points outside src/: ${target}`);

  return `${pkg.outSrc}/${target.slice('./src/'.length)}`;
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tokenize } from '../../../packages/cli/src/utils/ts-scanner';
import { CARRIED_FIELDS, SCOPE } from '../pack.constants';
import { mergePeers } from './peers';
import { exportTarget, type Manifest, type WorkspacePackage } from './workspace';

/** An internal package that can't load without some of its optional peers. */
export interface PackedModule {
  /** The optional peers it imports as it loads (its `bunavel.staticPeers`). */
  staticPeers: string[];
  /** The public entry that loads it: `bunavel/queue`. */
  entry: string;
}

/** Whether `source` has `export * from '<name>'`. */
function reExportsAll(source: string, name: string): boolean {
  const code = tokenize(source).filter((t) => t.kind !== 'comment');

  return code.some(
    (t, k) =>
      t.kind === 'string' &&
      t.text.slice(1, -1) === name &&
      code[k - 1]?.text === 'from' &&
      code[k - 2]?.text === '*' &&
      code[k - 3]?.text === 'export',
  );
}

/**
 * The one `bunavel` entry whose file has `export * from '<name>'` (`bunavel/queue`): what a
 * bundle can import in the module's place. Throws when none or several do.
 */
function publicEntry(root: WorkspacePackage, name: string): string {
  const entries = Object.entries(root.manifest.exports ?? {})
    .filter(([, target]) => typeof target === 'string')
    .filter(([, target]) =>
      reExportsAll(readFileSync(join(root.dir, target as string), 'utf8'), name),
    )
    .map(([key]) => (key === '.' ? 'bunavel' : `bunavel${key.slice(1)}`));

  if (entries.length !== 1)
    throw new Error(
      `${name} has staticPeers, so one bunavel entry must have export * from '${name}' ` +
        `(found ${entries.length ? entries.join(', ') : 'none'})`,
    );

  return entries[0]!;
}

/**
 * `bunavel.modules` of the published package.json: by main entry file
 * (`src/internal/queue/index.ts`), the internal packages with `staticPeers`. `bunavel build`
 * reads it to leave a lazy `import()` of one of them external when those peers are missing, as
 * it does for a separate package.
 */
function packedModules(
  root: WorkspacePackage,
  internal: Map<string, WorkspacePackage>,
): Record<string, PackedModule> {
  const modules: Record<string, PackedModule> = {};

  for (const pkg of [...internal.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const staticPeers = pkg.manifest.bunavel?.staticPeers;

    if (!staticPeers?.length) continue;

    modules[exportTarget(pkg.name, internal)] = {
      staticPeers: [...staticPeers],
      entry: publicEntry(root, pkg.name),
    };
  }

  return modules;
}

/**
 * The published package.json: packages/bunavel's own fields, no dependencies (every
 * `@bunavel/*` package ships inside), the union of the packages' third-party peers, and
 * `bunavel.modules`.
 */
export function packedManifest(
  root: WorkspacePackage,
  internal: Map<string, WorkspacePackage>,
): Manifest {
  const source = root.manifest;
  const manifest: Manifest = { name: source.name, version: source.version };

  for (const field of CARRIED_FIELDS)
    if (source[field] !== undefined) Object.assign(manifest, { [field]: source[field] });

  const deps = Object.keys(source.dependencies ?? {}).filter((d) => !d.startsWith(SCOPE));

  if (deps.length) throw new Error(`bunavel depends on third-party packages: ${deps.join(', ')}`);

  // Only peers are carried: a runtime dependency of an internal package would be dropped.
  for (const pkg of [root, ...internal.values()]) {
    const own = [
      ...Object.keys(pkg.manifest.optionalDependencies ?? {}).filter((d) => !d.startsWith(SCOPE)),
      ...(pkg === root ? [] : Object.keys(pkg.manifest.dependencies ?? {})).filter(
        (d) => !d.startsWith(SCOPE),
      ),
    ];

    if (own.length)
      throw new Error(`${pkg.name} has dependencies (${own.join(', ')}): make them peers`);
  }

  if (!source.bin) throw new Error('packages/bunavel has no bin');

  // npm publish drops a bin whose path starts with './', so write bare paths.
  manifest.bin = Object.fromEntries(
    Object.entries(source.bin).map(([name, path]) => [name, bareBin(path)]),
  );

  manifest.files = ['src', 'README.md', 'LICENSE'];
  Object.assign(manifest, mergePeers([root, ...internal.values()]));
  manifest.bunavel = { modules: packedModules(root, internal) };

  return manifest;
}

function bareBin(path: string): string {
  return path.replace(/^(\.\/)+/, '');
}

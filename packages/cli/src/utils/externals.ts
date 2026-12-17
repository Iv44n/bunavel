import { realpathSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { BunPlugin } from 'bun';
import { UNDECLARED_LAZY_IMPORTS } from '../cli.constants';
import {
  bunavelPackages,
  findPackage,
  resolves,
  type PackageInfo,
  type PackedModule,
} from './packages';

/**
 * The optional peers of bunavel packages (react, react-email, better-auth, `@bunavel/queue`...).
 * They're imported with `import()` the first time a feature needs them, so an app that doesn't
 * send mail never loads React, and one without Redis never needs BullMQ's connection code.
 */
export function lazyPeerSpecs(packages: PackageInfo[]): string[] {
  const specs = new Set<string>();

  for (const pkg of packages) {
    const meta = pkg.json.peerDependenciesMeta ?? {};

    for (const name of Object.keys(meta)) if (meta[name]?.optional) specs.add(name);

    // The published `bunavel` carries every `@bunavel/*` package, and their lazy imports too.
    const undeclared =
      pkg.name === 'bunavel'
        ? Object.values(UNDECLARED_LAZY_IMPORTS).flat()
        : (UNDECLARED_LAZY_IMPORTS[pkg.name] ?? []);

    for (const name of undeclared) specs.add(name);
  }

  return [...specs].sort();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** `@scope/name` or `name` out of a specifier with a subpath. */
const packageName = (spec: string) =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/');

/**
 * Whether an optional peer that resolves can load: a peer that is itself a package with
 * `staticPeers` (`@bunavel/queue` loads bullmq and ioredis at startup) fails to bundle when one of those
 * is missing, as surely as a peer that isn't installed.
 */
function loadable(spec: string, from: string): boolean {
  const pkg = findPackage(packageName(spec), from);

  if (!pkg) return true;

  return (pkg.json.bunavel?.staticPeers ?? []).every((peer) => resolves(peer, pkg.dir + sep));
}

/** The `bunavel.modules` of the published `bunavel`, by absolute entry file (as linked and real). */
function packedModules(
  packages: PackageInfo[],
): Map<string, { dir: string; module: PackedModule }> {
  const modules = new Map<string, { dir: string; module: PackedModule }>();

  for (const pkg of packages) {
    for (const [file, module] of Object.entries(pkg.json.bunavel?.modules ?? {})) {
      // Only a public entry can stand in for the module in a bundle.
      if (typeof module.entry !== 'string' || !module.entry.startsWith('bunavel')) continue;

      for (const dir of [pkg.dir, realpathSync(pkg.dir)])
        modules.set(join(dir, file), { dir: pkg.dir, module });
    }
  }

  return modules;
}

/**
 * A Bun.build plugin that leaves an optional peer external where, and only where, a bunavel
 * package imports it with `import()` and it doesn't resolve from there, or can't load because
 * its own `staticPeers` are missing (a lazy `@bunavel/queue` without bullmq). Static imports,
 * and imports from the app's own code, are never touched: a missing package there is a real error
 * the build must report. Bundling would otherwise fail on an unresolvable
 * `import('react-email')` the app never reaches; left external, it fails only if reached,
 * which is the contract of running unbundled. Peers that resolve are bundled (so a `--compile`
 * executable carries them), still behind their lazy `import()`.
 *
 * Per importer rather than the global `external` option, on purpose: `external` applies to every
 * importer, so marking `@react-email/render` (missing next to @bunavel/mail) external would also
 * cut it out of react-email, which depends on it, and Bun then hoists it to a static import.
 */
export function lazyPeersPlugin(root: string): { plugin: BunPlugin; externalized: Set<string> } {
  const packages = bunavelPackages(root);
  const specs = lazyPeerSpecs(packages);
  const dirs = packages.flatMap((p) => [p.dir, realpathSync(p.dir)].map((d) => d + sep));
  const inBunavel = (file: string) => dirs.some((d) => file.startsWith(d));
  const modules = packedModules(packages);
  const externalized = new Set<string>();
  const filter = specs.length
    ? new RegExp(`^(${specs.map(escape).join('|')})(/.*)?$`)
    : /^\0never$/;
  const plugin: BunPlugin = {
    name: 'bunavel-lazy-peers',
    setup(build) {
      build.onResolve({ filter }, (args) => {
        if (args.kind !== 'dynamic-import' || !inBunavel(args.importer)) return undefined;

        const from = dirname(args.importer) + '/';

        if (resolves(args.path, from) && loadable(args.path, from)) return undefined;

        externalized.add(args.path);

        return { path: args.path, external: true };
      });

      if (!modules.size) return;

      // The published `bunavel`: its lazy imports of the packages it carries are relative.
      build.onResolve({ filter: /^\.\.?\// }, (args) => {
        if (args.kind !== 'dynamic-import' || !inBunavel(args.importer)) return undefined;

        let file: string;

        try {
          file = Bun.resolveSync(args.path, dirname(args.importer));
        } catch {
          return undefined;
        }

        const hit = modules.get(file);

        if (!hit || hit.module.staticPeers.every((peer) => resolves(peer, hit.dir + sep)))
          return undefined;

        // Its public entry, which resolves next to the bundle at run time and fails there, if
        // reached, with the error naming the peers to add.
        const path = hit.module.entry;

        externalized.add(path);

        return { path, external: true };
      });
    },
  };

  return { plugin, externalized };
}

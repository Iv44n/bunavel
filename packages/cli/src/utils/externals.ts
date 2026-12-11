import { realpathSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import type { BunPlugin } from 'bun';
import { UNDECLARED_LAZY_IMPORTS } from '../cli.constants';
import { bunavelPackages, resolves, type PackageInfo } from './packages';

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

    for (const name of UNDECLARED_LAZY_IMPORTS[pkg.name] ?? []) specs.add(name);
  }

  return [...specs].sort();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * A Bun.build plugin that leaves an optional peer external where, and only where, a bunavel
 * package imports it with `import()` and it doesn't resolve from there. Static imports, and
 * imports from the app's own code, are never touched: a missing package there is a real error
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
  const externalized = new Set<string>();
  const filter = specs.length
    ? new RegExp(`^(${specs.map(escape).join('|')})(/.*)?$`)
    : /^\0never$/;
  const plugin: BunPlugin = {
    name: 'bunavel-lazy-peers',
    setup(build) {
      build.onResolve({ filter }, (args) => {
        if (args.kind !== 'dynamic-import' || !inBunavel(args.importer)) return undefined;

        if (resolves(args.path, dirname(args.importer) + '/')) return undefined;

        externalized.add(args.path);

        return { path: args.path, external: true };
      });
    },
  };

  return { plugin, externalized };
}

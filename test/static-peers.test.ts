// `bunavel.staticPeers` in each package.json lists the optional peers its main entry loads at
// startup (it can't load without them); `bunavel build` reads it to decide whether a lazy
// `import()` of the package can be bundled. This keeps the list in step with the sources: it
// walks the static, non-type imports (and relative require() calls) reachable from the
// package's "." export (separate entries such as `@bunavel/inngest/testing` aren't part of
// that graph).
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REPO } from './fixtures/cli-harness';

interface Pkg {
  name: string;
  exports: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  bunavel?: { staticPeers?: string[] };
}

const transpiler = new Bun.Transpiler({ loader: 'ts' });

/** Package names imported statically (types erased) by the files reachable from `entry`. */
function staticImports(entry: string): Set<string> {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const queue = [entry];

  while (queue.length) {
    const file = queue.pop()!;

    if (seen.has(file)) continue;

    seen.add(file);

    for (const imp of transpiler.scanImports(readFileSync(file, 'utf8'))) {
      const relative = imp.path.startsWith('.');

      // A relative require() is how a package loads its peer modules at startup (requirePeer);
      // a bare one may be a lazy load inside a function, so only imports count for packages.
      if (imp.kind !== 'import-statement' && !(relative && imp.kind === 'require-call')) continue;

      if (relative) {
        const resolved = Bun.resolveSync(imp.path, dirname(file));

        // Only code is scanned: a JSON import (package.json for the version) has no imports.
        if (/\.[cm]?[jt]sx?$/.test(resolved)) queue.push(resolved);
      } else {
        const parts = imp.path.split('/');

        packages.add(parts.slice(0, imp.path.startsWith('@') ? 2 : 1).join('/'));
      }
    }
  }

  return packages;
}

test('staticPeers matches the optional peers each main entry loads at startup', () => {
  const drift: Record<string, { declared: string[]; imported: string[] }> = {};
  let checked = 0;

  for (const dir of readdirSync(join(REPO, 'packages'))) {
    const root = join(REPO, 'packages', dir);
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Pkg;
    const optional = Object.entries(pkg.peerDependenciesMeta ?? {})
      .filter(([, meta]) => meta.optional)
      .map(([name]) => name);
    const imports = staticImports(join(root, pkg.exports['.']!));
    const imported = optional.filter((name) => imports.has(name)).sort();
    const declared = [...(pkg.bunavel?.staticPeers ?? [])].sort();

    checked++;

    if (JSON.stringify(imported) !== JSON.stringify(declared))
      drift[pkg.name] = { declared, imported };
  }

  expect(checked).toBeGreaterThan(30);
  expect(drift).toEqual({});
});

// The release assembly's specifier rewriting and peer merging (scripts/pack/): every form of
// `@bunavel/*` specifier maps to a relative path by the package's `exports`, and anything it
// can't map, or peers it can't merge, fail the assembly.
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { mergePeers } from '../scripts/pack/utils/peers';
import { rewriteSource } from '../scripts/pack/utils/rewrite';
import type { Manifest, WorkspacePackage } from '../scripts/pack/utils/workspace';

const repo = '/repo';
const out = '/out';

function pkg(name: string, manifest: Partial<Manifest> = {}): WorkspacePackage {
  const short = name.replace('@bunavel/', '');

  return {
    name,
    dir: join(repo, 'packages', short),
    manifest: { name, version: '1.0.0', exports: { '.': './src/index.ts' }, ...manifest },
    outSrc: `src/internal/${short}`,
  };
}

const core = pkg('@bunavel/core', {
  exports: { '.': './src/index.ts', './internal': './src/internal.ts' },
});
const http = pkg('@bunavel/http', {
  exports: { '.': './src/index.ts', './ws': './src/ws/index.ts' },
});
const mail = pkg('@bunavel/mail');
const internal = new Map([core, http, mail].map((p) => [p.name, p]));

/** `source` as mail's `src/<file>` is published. */
const rewrite = (source: string, file = 'mailer/mailer.ts') =>
  rewriteSource(source, join(mail.dir, 'src', file), mail, join(out, mail.outSrc, file), {
    out,
    internal,
  });

test('every specifier form maps to a relative path by the exports map', () => {
  const source = [
    "import { Module } from '@bunavel/core';",
    "import type { Context } from '@bunavel/http';",
    "export { x } from '@bunavel/core/internal';",
    "import '@bunavel/http/ws';",
    "const a = await import('@bunavel/core' as string);",
    "type B = typeof import('@bunavel/http');",
    'const c = require("@bunavel/core");',
    "declare module '@bunavel/http' {}",
    "import { y } from /* a comment */ '@bunavel/core';",
    '/// <reference types="@bunavel/http" />',
    "// import { z } from '@bunavel/core'; comments stay as written",
    "/** declare module '@bunavel/graphql' { ... } */",
  ].join('\n');

  expect(rewrite(source).split('\n')).toEqual([
    "import { Module } from '../../core/index';",
    "import type { Context } from '../../http/index';",
    "export { x } from '../../core/internal';",
    "import '../../http/ws/index';",
    "const a = await import('../../core/index' as string);",
    "type B = typeof import('../../http/index');",
    'const c = require("../../core/index");',
    "declare module '../../http/index' {}",
    "import { y } from /* a comment */ '../../core/index';",
    '/// <reference path="../../http/index.ts" />',
    "// import { z } from '@bunavel/core'; comments stay as written",
    "/** declare module '@bunavel/graphql' { ... } */",
  ]);
});

test("the package's own package.json becomes bunavel's", () => {
  expect(rewrite("import { version } from '../package.json' with { type: 'json' };", 'x.ts')).toBe(
    "import { version } from '../../../package.json' with { type: 'json' };",
  );
});

test('specifiers it cannot map fail, naming the file', () => {
  expect(() => rewrite("import '@bunavel/nope';")).toThrow(
    "packages/mail/src/mailer/mailer.ts: can't map '@bunavel/nope'",
  );
  expect(() => rewrite("import '@bunavel/http/missing';")).toThrow(
    'has no string export "./missing"',
  );
  expect(() => rewrite("import '../../core/src/x';")).toThrow("leaves @bunavel/mail's src/");
  expect(() => rewrite("import('@bunavel/' + name);")).toThrow("can't map '@bunavel/'");
});

test('a @bunavel/ literal outside an import fails, unless allowed for its file', () => {
  const outside = 'names a workspace package outside an import';

  expect(() => rewrite("const s = '@bunavel/queue'; await import(s);")).toThrow(outside);
  expect(() => rewrite("import.meta.resolve('@bunavel/core');")).toThrow(outside);
  expect(() => rewrite('import(`@bunavel/${name}`);')).toThrow(outside);
  expect(() => rewrite("throw new Error('register OutboxModule from @bunavel/outbox');")).toThrow(
    outside,
  );
});

test('peers merge into one optional set; @bunavel/* peers are dropped', () => {
  const merged = mergePeers([
    pkg('@bunavel/a', {
      peerDependencies: { '@bunavel/core': 'workspace:^', react: '^18.0.0 || ^19.0.0' },
      peerDependenciesMeta: { react: { optional: true } },
    }),
    pkg('@bunavel/b', {
      peerDependencies: { react: '^19.0.0', zod: '^4.0.0' },
      peerDependenciesMeta: { react: { optional: true }, zod: { optional: true } },
    }),
  ]);

  expect(merged).toEqual({
    peerDependencies: { react: '^19.0.0', zod: '^4.0.0' },
    peerDependenciesMeta: { react: { optional: true }, zod: { optional: true } },
  });
});

/** The range kept for `react` when two packages declare `a` and `b`, in either order. */
/** Every order of `items`. */
const orders = <T>(items: T[]): T[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((item, i) =>
        orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
      );

/** The ranges kept for `react` when packages declare `ranges`, in every order (deduplicated). */
function keptRange(...ranges: string[]): string[] {
  const peer = (name: string, range: string) =>
    pkg(name, {
      peerDependencies: { react: range },
      peerDependenciesMeta: { react: { optional: true } },
    });
  const declared = ranges.map((range, i) => peer(`@bunavel/p${i}`, range));

  return [...new Set(orders(declared).map((o) => mergePeers(o).peerDependencies.react!))];
}

test('the narrowest range wins, whatever the packages order', () => {
  expect(keptRange('>=1.0.0', '^1.0.0')).toEqual(['^1.0.0']);
  expect(keptRange('^1.2.0', '~1.2.0')).toEqual(['~1.2.0']);
  expect(keptRange('*', '^1.0.0')).toEqual(['^1.0.0']);
  expect(keptRange('>=1.3', '^1.3.0')).toEqual(['^1.3.0']);
  expect(keptRange('^18.0.0 || ^19.0.0', '^19.0.0')).toEqual(['^19.0.0']);
  expect(keptRange('^0.45.0 || >=1.0.0-rc.0 <2.0.0', '>=1.0.0-rc.0 <2.0.0')).toEqual([
    '>=1.0.0-rc.0 <2.0.0',
  ]);
  // Three ranges: folding them two at a time would depend on the order.
  expect(keptRange('^17.0.0 || ^18.0.0', '^18.0.0 || ^19.0.0', '^18.0.0')).toEqual(['^18.0.0']);
  // Bounds between prereleases.
  expect(keptRange('>1.0.0-rc.1', '>=1.0.0-rc.2')).toEqual(['>=1.0.0-rc.2']);
});

test('a peerDependenciesMeta entry without its peer fails', () => {
  expect(() =>
    mergePeers([pkg('@bunavel/a', { peerDependenciesMeta: { react: { optional: true } } })]),
  ).toThrow("@bunavel/a: peerDependenciesMeta lists react, which isn't a peer");
});

test('incompatible or unmergeable peer ranges fail', () => {
  const peer = (name: string, range: string) =>
    pkg(name, {
      peerDependencies: { react: range },
      peerDependenciesMeta: { react: { optional: true } },
    });

  expect(() => mergePeers([peer('@bunavel/a', '^18.0.0'), peer('@bunavel/b', '^19.0.0')])).toThrow(
    'incompatible peer ranges for react: @bunavel/a wants ^18.0.0, @bunavel/b wants ^19.0.0',
  );
  expect(() =>
    mergePeers([peer('@bunavel/a', '>=18.0.0 <19.5.0'), peer('@bunavel/b', '>=19.0.0 <20.0.0')]),
  ).toThrow('no peer range is contained in all the others');
});

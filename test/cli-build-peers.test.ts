// `bunavel build` with a lazily imported bunavel package that is installed but can't load: its
// own optional peers, which it imports statically (`staticPeers`), are missing. As
// @bunavel/health imports @bunavel/queue in an app without bullmq: the import is left external.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedProject } from '../packages/cli/src/interfaces/config.interface';
import { buildPlan } from '../packages/cli/src/utils/build-plan';
import { tempDir } from './fixtures/cli-harness';

const { dir: root, cleanup } = tempDir('bunavel-cli-build-peers-');

afterAll(cleanup);

const files: Record<string, string> = {
  'package.json': JSON.stringify({
    name: 'peers-app',
    dependencies: { '@bunavel/fake-health': '*' },
  }),
  // Imports @bunavel/fake-queue lazily, as an optional peer.
  'node_modules/@bunavel/fake-health/package.json': JSON.stringify({
    name: '@bunavel/fake-health',
    version: '1.0.0',
    type: 'module',
    exports: './index.js',
    peerDependencies: { '@bunavel/fake-queue': '*' },
    peerDependenciesMeta: { '@bunavel/fake-queue': { optional: true } },
  }),
  'node_modules/@bunavel/fake-health/index.js': [
    "export const ready = 'ready';",
    "export const queueCheck = () => import('@bunavel/fake-queue');",
  ].join('\n'),
  // Installed, but its SDK (a static import) isn't.
  'node_modules/@bunavel/fake-queue/package.json': JSON.stringify({
    name: '@bunavel/fake-queue',
    version: '1.0.0',
    type: 'module',
    exports: './index.js',
    peerDependencies: { 'missing-queue-sdk': '*' },
    peerDependenciesMeta: { 'missing-queue-sdk': { optional: true } },
    bunavel: { staticPeers: ['missing-queue-sdk'] },
  }),
  'node_modules/@bunavel/fake-queue/index.js': "export { Queue } from 'missing-queue-sdk';\n",
  'src/main.ts': [
    "import { queueCheck, ready } from '@bunavel/fake-health';",
    'console.log(ready);',
    "await queueCheck().catch(() => console.log('queue check failed'));",
  ].join('\n'),
};

/** The app in a folder of its own (Bun's resolver caches what a folder holds). */
function app(dir: string, extra: Record<string, string> = {}): ResolvedProject {
  for (const [path, content] of Object.entries({ ...files, ...extra })) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }

  return {
    name: 'demo',
    type: 'app',
    root: dir,
    sourceRoot: join(dir, 'src'),
    entryPath: join(dir, 'src', 'main.ts'),
    build: {},
  };
}

test('a lazy bunavel package whose static peers are missing is left external', async () => {
  const dir = join(root, 'missing');
  const project = app(dir);
  const plan = buildPlan({ root: dir, config: {} }, project, join(dir, 'src', 'main.ts'), {});
  const without = await Bun.build({ ...plan.options, plugins: [], outdir: join(dir, 'no-ext') });

  expect(without.success).toBe(false); // what bunavel build avoids
  const result = await Bun.build(plan.options);

  expect(result.logs.map(String)).toEqual([]);
  expect(result.success).toBe(true);
  expect([...plan.externalized]).toEqual(['@bunavel/fake-queue']);
  const run = Bun.spawnSync([process.execPath, join(dir, 'dist', 'main.js')], { cwd: dir });

  expect(run.stdout.toString()).toBe('ready\nqueue check failed\n');
});

test('once the static peer is installed, the package is bundled', async () => {
  const dir = join(root, 'installed');
  const project = app(dir, {
    'node_modules/missing-queue-sdk/package.json': JSON.stringify({
      name: 'missing-queue-sdk',
      type: 'module',
      exports: './index.js',
    }),
    'node_modules/missing-queue-sdk/index.js': 'export class Queue {}\n',
  });
  const plan = buildPlan({ root: dir, config: {} }, project, join(dir, 'src', 'main.ts'), {});
  const result = await Bun.build(plan.options);

  expect(result.success).toBe(true);
  expect(plan.externalized.size).toBe(0);
});

// bunavel's own sources write these imports as `import('@bunavel/queue' as string)`, so that
// TypeScript doesn't follow them; Bun must still see the literal (to bundle or externalize it).
const asString = {
  'node_modules/@bunavel/fake-health/package.json': JSON.stringify({
    name: '@bunavel/fake-health',
    version: '1.0.0',
    type: 'module',
    exports: './index.ts',
    peerDependencies: { '@bunavel/fake-queue': '*' },
    peerDependenciesMeta: { '@bunavel/fake-queue': { optional: true } },
  }),
  'node_modules/@bunavel/fake-health/index.ts': [
    "export const ready: string = 'ready';",
    "export const queueCheck = () => import('@bunavel/fake-queue' as string);",
  ].join('\n'),
};
const sdk = {
  'node_modules/missing-queue-sdk/package.json': JSON.stringify({
    name: 'missing-queue-sdk',
    type: 'module',
    exports: './index.js',
  }),
  'node_modules/missing-queue-sdk/index.js': 'export class Queue {}\n',
};

test('`import(... as string)` in a .ts package is treated like a literal import()', async () => {
  for (const [name, extra, external] of [
    ['as-string-missing', {}, ['@bunavel/fake-queue']],
    ['as-string-installed', sdk, []],
  ] as const) {
    const dir = join(root, name);
    const project = app(dir, { ...asString, ...extra });
    const plan = buildPlan({ root: dir, config: {} }, project, join(dir, 'src', 'main.ts'), {});
    const result = await Bun.build(plan.options);

    expect(result.success).toBe(true);
    expect([...plan.externalized]).toEqual([...external]);
    const bundle = await Bun.file(join(dir, 'dist', 'main.js')).text();

    // External: the import stays a literal; bundled: the package's code is in the bundle.
    if (external.length) expect(bundle).toMatch(/import\(["']@bunavel\/fake-queue["']\)/);
    else expect(bundle).toContain('class Queue');
  }
});

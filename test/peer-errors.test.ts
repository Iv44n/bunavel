// A lazily loaded @bunavel/* package that can't load (its own optional peers missing, or left out
// of a build): the error names the SDK to install, since `bunavel` already brings the package.
// The loaders run from a copy next to a node_modules whose @bunavel/queue and /inngest throw as
// they load, as they do without bullmq, ioredis or inngest.
import { afterAll, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-peer-errors-');

afterAll(cleanup);

for (const name of ['queue', 'inngest']) {
  const pkg = join(dir, 'node_modules', '@bunavel', name);

  mkdirSync(pkg, { recursive: true });
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name: `@bunavel/${name}`, type: 'module', exports: './index.js' }),
  );
  writeFileSync(join(pkg, 'index.js'), `import 'missing-sdk-of-${name}';\n`);
}

copyFileSync(join(REPO, 'packages/health/src/utils/peers.ts'), join(dir, 'health-peers.ts'));
copyFileSync(join(REPO, 'packages/outbox/src/utils/peers.ts'), join(dir, 'outbox-peers.ts'));

const health = await import(join(dir, 'health-peers.ts'));
const outbox = await import(join(dir, 'outbox-peers.ts'));

test('health and outbox name bullmq and ioredis for @bunavel/queue', async () => {
  const message =
    '@bunavel/queue needs bullmq and ioredis: bun add bullmq ioredis, and register QueueModule';

  await expect(health.loadQueue()).rejects.toThrow(message);
  await expect(outbox.loadQueue()).rejects.toThrow(message);
});

test('outbox names inngest for @bunavel/inngest', async () => {
  await expect(outbox.loadInngest()).rejects.toThrow(
    '@bunavel/inngest needs inngest: bun add inngest, and register InngestModule',
  );
});

test("lazy imports of packages with staticPeers stay out of TypeScript's program", () => {
  // `import('@bunavel/queue')` makes tsc (and bun check) type-check @bunavel/queue in every app
  // that imports bunavel/health, mail or outbox, failing where bullmq isn't installed.
  const withStatic = [...new Bun.Glob('packages/*/package.json').scanSync({ cwd: REPO })]
    .map((f) => JSON.parse(readFileSync(join(REPO, f), 'utf8')))
    .filter((p) => p.bunavel?.staticPeers)
    .map((p) => p.name as string);
  const literal = new RegExp(`import\\('(${withStatic.join('|')})'\\)`);
  const found: string[] = [];

  expect(withStatic).toContain('@bunavel/queue');

  for (const file of new Bun.Glob('packages/*/src/**/*.ts').scanSync({ cwd: REPO })) {
    if (literal.test(readFileSync(join(REPO, file), 'utf8'))) found.push(file);
  }

  expect(found).toEqual([]);
});

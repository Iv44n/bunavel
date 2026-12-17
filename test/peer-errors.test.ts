// A lazily loaded @bunavel/* package that can't load (its own optional peers missing, or left out
// of a build): the error names the SDK to install, since `bunavel` already brings the package.
// The loaders run from a copy next to a node_modules whose @bunavel/queue, /inngest, /typeorm and
// /mongoose throw as they load, as they do without their SDKs.
import { afterAll, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-peer-errors-');

afterAll(cleanup);

/** A fake `@bunavel/<name>` in `root`'s node_modules whose index.js is `code`. */
function fakePackage(root: string, name: string, code: string): void {
  const pkg = join(root, 'node_modules', '@bunavel', name);

  mkdirSync(pkg, { recursive: true });
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name: `@bunavel/${name}`, type: 'module', exports: './index.js' }),
  );
  writeFileSync(join(pkg, 'index.js'), code);
}

/** Copies health's (and outbox's) loaders into `root`, next to @bunavel/core. */
function copyLoaders(root: string): void {
  symlinkSync(join(REPO, 'packages', 'core'), join(root, 'node_modules', '@bunavel', 'core'));

  for (const file of ['peers.ts', 'orm-peers.ts', 'missing-peer.ts'])
    copyFileSync(join(REPO, 'packages/health/src/utils', file), join(root, file));

  copyFileSync(join(REPO, 'packages/outbox/src/utils/peers.ts'), join(root, 'outbox-peers.ts'));
}

/** A fake package failing as requirePeer does: its error's cause is `sdk`'s resolve error. */
const withoutSdk = (name: string, sdk: string) =>
  [
    "import { createRequire } from 'node:module';",
    `try { createRequire(import.meta.url)('${sdk}'); } catch (cause) {`,
    `  throw new Error('bunavel/${name} needs ${sdk}', { cause });`,
    '}',
  ].join('\n');

// @bunavel/queue without bullmq; @bunavel/inngest without inngest (a subpath, as inngest/bun);
// @bunavel/typeorm and /mongoose without their SDKs.
fakePackage(dir, 'queue', withoutSdk('queue', 'bullmq'));
fakePackage(dir, 'inngest', withoutSdk('inngest', 'inngest/bun'));

for (const name of ['typeorm', 'mongoose']) fakePackage(dir, name, withoutSdk(name, name));

copyLoaders(dir);

const health = await import(join(dir, 'peers.ts'));
const outbox = await import(join(dir, 'outbox-peers.ts'));
const orm = await import(join(dir, 'orm-peers.ts'));

test('health and outbox name bullmq and ioredis for bunavel/queue', async () => {
  const message =
    'bunavel/queue needs bullmq and ioredis: bun add bullmq ioredis, and register QueueModule';

  await expect(health.loadQueue()).rejects.toThrow(message);
  await expect(outbox.loadQueue()).rejects.toThrow(message);
});

test('health names typeorm and mongoose for their bunavel packages', async () => {
  await expect(orm.loadTypeOrm()).rejects.toThrow(
    'bunavel/typeorm needs typeorm: bun add typeorm, and register TypeOrmModule',
  );
  await expect(orm.loadMongoose()).rejects.toThrow(
    'bunavel/mongoose needs mongoose: bun add mongoose, and register MongooseModule',
  );
});

test('health says an ORM package is not installed, and rethrows its other errors', async () => {
  const { dir: other, cleanup: cleanupOther } = tempDir('bunavel-peer-errors-other-');
  const boom = "throw new Error('mongoose module failed');\n";

  try {
    // No @bunavel/typeorm at all; an @bunavel/mongoose that fails for its own reason.
    fakePackage(other, 'mongoose', boom);
    copyLoaders(other);
    const loaders = await import(join(other, 'orm-peers.ts'));

    await expect(loaders.loadTypeOrm()).rejects.toThrow(
      'bunavel/typeorm is not installed; install bunavel and register TypeOrmModule',
    );
    await expect(loaders.loadMongoose()).rejects.toThrow('mongoose module failed');
  } finally {
    cleanupOther();
  }
});

test('a package that is not there is not blamed on its SDK; other failures carry their cause', async () => {
  const { dir: other, cleanup: cleanupOther } = tempDir('bunavel-peer-errors-absent-');

  try {
    // No @bunavel/queue or /inngest at all (a bundle run without node_modules); an @bunavel/sql
    // that fails for its own reason.
    fakePackage(other, 'sql', "throw new Error('sql module failed');\n");
    copyLoaders(other);
    const healthLoaders = await import(join(other, 'peers.ts'));
    const outboxLoaders = await import(join(other, 'outbox-peers.ts'));

    for (const load of [healthLoaders.loadQueue, outboxLoaders.loadQueue]) {
      await expect(load()).rejects.toThrow(
        'bunavel/queue is not installed; install bunavel and register QueueModule',
      );
    }

    await expect(outboxLoaders.loadInngest()).rejects.toThrow(
      'bunavel/inngest is not installed; install bunavel and register InngestModule',
    );
    await expect(healthLoaders.loadSql()).rejects.toThrow(
      'bunavel/sql failed to load: sql module failed',
    );
  } finally {
    cleanupOther();
  }
});

test('a package with its SDK installed that fails otherwise is not blamed on the SDK', async () => {
  const { dir: other, cleanup: cleanupOther } = tempDir('bunavel-peer-errors-broken-');

  try {
    // As ioredis throwing a TypeError while @bunavel/queue loads.
    fakePackage(other, 'queue', "throw new TypeError('ioredis broke');\n");
    fakePackage(other, 'inngest', "throw new TypeError('inngest broke');\n");
    copyLoaders(other);
    const healthLoaders = await import(join(other, 'peers.ts'));
    const outboxLoaders = await import(join(other, 'outbox-peers.ts'));

    for (const load of [healthLoaders.loadQueue, outboxLoaders.loadQueue])
      await expect(load()).rejects.toThrow('bunavel/queue failed to load: ioredis broke');

    await expect(outboxLoaders.loadInngest()).rejects.toThrow(
      'bunavel/inngest failed to load: inngest broke',
    );
  } finally {
    cleanupOther();
  }
});

test('outbox names inngest for bunavel/inngest', async () => {
  await expect(outbox.loadInngest()).rejects.toThrow(
    'bunavel/inngest needs inngest: bun add inngest, and register InngestModule',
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

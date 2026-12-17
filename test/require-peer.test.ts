// Optional peers a package needs as soon as it loads (mongoose for bunavel/mongoose...): without
// one, loading the package fails with an error naming the fix, not Bun's "Cannot find package".
import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { missingPeerError, requirePeer } from '../packages/core/src/internal';
import { REPO, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-require-peer-');

afterAll(cleanup);

// A node_modules with @bunavel/core and one peer that is installed but misses its own dependency.
mkdirSync(join(dir, 'node_modules', '@bunavel'), { recursive: true });
symlinkSync(join(REPO, 'packages', 'core'), join(dir, 'node_modules', '@bunavel', 'core'));
mkdirSync(join(dir, 'node_modules', 'broken-peer'));
writeFileSync(
  join(dir, 'node_modules', 'broken-peer', 'package.json'),
  JSON.stringify({ name: 'broken-peer', main: 'index.js' }),
);
writeFileSync(
  join(dir, 'node_modules', 'broken-peer', 'index.js'),
  "module.exports = require('dependency-of-broken-peer');\n",
);
// An ES module importing a peer that isn't installed, as each package's peer modules do.
writeFileSync(join(dir, 'imports-missing.ts'), "export { x } from 'no-such-peer-d4';\n");

const fromDir = createRequire(join(dir, 'app.js'));

describe('requirePeer', () => {
  test('a peer that does not resolve throws the error naming the fix, with the cause', () => {
    let thrown: unknown;

    try {
      requirePeer({ feature: 'bunavel/demo', specifier: 'no-such-peer-a1' }, () =>
        require('no-such-peer-a1'),
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(
      'bunavel/demo needs no-such-peer-a1: bun add no-such-peer-a1',
    );
    expect(String((thrown as Error).cause)).toContain("Cannot find module 'no-such-peer-a1'");
  });

  test('a required ES module whose static import of the peer does not resolve', () => {
    expect(() =>
      requirePeer({ feature: 'bunavel/demo', specifier: 'no-such-peer-d4' }, () =>
        fromDir('./imports-missing.ts'),
      ),
    ).toThrow('bunavel/demo needs no-such-peer-d4: bun add no-such-peer-d4');
  });

  test('install lists every package to add; dev names `bun add -d`', () => {
    expect(() =>
      requirePeer(
        {
          feature: 'bunavel/demo',
          specifier: '@no-such/peer-b2/sub',
          install: ['@no-such/peer-b2', 'other'],
        },
        () => require('@no-such/peer-b2/sub'),
      ),
    ).toThrow('bunavel/demo needs @no-such/peer-b2 and other: bun add @no-such/peer-b2 other');
    expect(
      missingPeerError({ feature: 'x/testing', specifier: '@scope/t/sub', dev: true }).message,
    ).toBe('x/testing needs @scope/t: bun add -d @scope/t');
  });

  test('a peer missing one of its own dependencies rethrows that error unchanged', () => {
    expect(() =>
      requirePeer({ feature: 'bunavel/demo', specifier: 'broken-peer' }, () =>
        fromDir('broken-peer'),
      ),
    ).toThrow("Cannot find module 'dependency-of-broken-peer'");
  });

  test('any other error is rethrown as is', () => {
    const boom = new Error('boom');

    expect(() =>
      requirePeer({ feature: 'bunavel/demo', specifier: 'x' }, () => {
        throw boom;
      }),
    ).toThrow(boom);
  });
});

describe('installed peers', () => {
  test('are the copies the app imports (ESM builds, also for a separate CommonJS build)', async () => {
    const queue = require('../packages/queue/src/utils/peers');
    const graphql = require('../packages/graphql/src/utils/peers');
    const inngest = require('../packages/inngest/src/utils/peers');

    expect(queue.Queue).toBe((await import('bullmq')).Queue);
    expect(graphql.GraphQLError).toBe((await import('graphql')).GraphQLError);
    expect(graphql.makeServer).toBe((await import('graphql-ws')).makeServer);
    expect(inngest.NonRetriableError).toBe((await import('inngest')).NonRetriableError);
    expect(inngest.serve).toBe((await import('inngest/bun')).serve);
  });

  test('leave each package loadable with require() (no top-level await)', () => {
    for (const name of ['mongoose', 'typeorm', 'queue', 'graphql', 'inngest'])
      expect(typeof require(`../packages/${name}/src/index.ts`)).toBe('object');

    expect(typeof require('../packages/inngest/src/testing.ts')).toBe('object');
  });
});

// Each package's peer modules, loaded from a folder whose node_modules has only @bunavel/core:
// loading them (what importing the package does first) fails naming the packages to add.
describe('loading a package without its peers', () => {
  const cases: [string, string][] = [
    ['mongoose/src/utils/peers', 'bunavel/mongoose needs mongoose: bun add mongoose'],
    ['typeorm/src/utils/peers', 'bunavel/typeorm needs typeorm: bun add typeorm'],
    ['queue/src/utils/peers', 'bunavel/queue needs bullmq and ioredis: bun add bullmq ioredis'],
    [
      'graphql/src/utils/peers',
      'bunavel/graphql needs graphql and graphql-ws: bun add graphql graphql-ws',
    ],
    ['inngest/src/utils/peers', 'bunavel/inngest needs inngest: bun add inngest'],
    [
      'inngest/src/testing/utils/peers',
      'bunavel/inngest/testing needs @inngest/test: bun add -d @inngest/test',
    ],
  ];

  for (const [path, message] of cases) {
    test(path, async () => {
      const copy = join(dir, path.replaceAll('/', '-'));

      cpSync(join(REPO, 'packages', path), copy, { recursive: true });

      await expect(import(join(copy, 'index.ts'))).rejects.toThrow(message);
    });
  }
});

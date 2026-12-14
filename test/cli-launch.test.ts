// What a first-time user sees: `bunavel info` lined up, the dependency ranges `new` writes, and
// generated files that fit in 100 columns.
import { afterAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  NEW_PROJECT_DEPENDENCIES,
  NEW_PROJECT_DEV_DEPENDENCIES,
} from '../packages/cli/src/cli.constants';
import { REPO, runCli, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-cli-launch-');

afterAll(cleanup);

const repoJson = (path: string) => JSON.parse(readFileSync(join(REPO, path), 'utf8'));

test('info sizes the name column to the longest package name', async () => {
  const r = await runCli(['info'], REPO);
  const rows = r.out.split('\n').filter((l) => l.startsWith('  @bunavel/'));
  const micro = rows.find((l) => l.includes('@bunavel/microservices'));

  expect(r.code).toBe(0);
  expect(micro).toMatch(/^ {2}@bunavel\/microservices {2}\d+\.\d+\.\d+/);
  // Every version starts in the same column.
  expect(new Set(rows.map((l) => l.search(/\d+\.\d+\.\d+/))).size).toBe(1);
});

test('new writes caret ranges: bunavel from its package.json, zod and @types/bun as the repo uses', async () => {
  expect((await runCli(['new', 'ranges', '--skip-install', '--skip-git'], base)).code).toBe(0);
  const pkg = JSON.parse(readFileSync(join(base, 'ranges', 'package.json'), 'utf8'));
  const root = repoJson('package.json');
  const typesBun = repoJson('node_modules/@types/bun/package.json').version as string;

  expect(pkg.dependencies.bunavel).toBe(`^${repoJson('packages/bunavel/package.json').version}`);
  expect(pkg.dependencies.zod).toBe(root.devDependencies.zod);
  expect(pkg.dependencies.zod).toBe(NEW_PROJECT_DEPENDENCIES.zod);
  expect(pkg.devDependencies['@types/bun']).toBe(NEW_PROJECT_DEV_DEPENDENCIES['@types/bun']);
  expect(Bun.semver.satisfies(typesBun, pkg.devDependencies['@types/bun'])).toBe(true);
  expect(JSON.stringify(pkg)).not.toContain('latest');
});

test('generated files fit in 100 columns, even for a long resource name', async () => {
  const app = join(base, 'wide');

  expect((await runCli(['new', 'wide', '--skip-install', '--skip-git'], base)).code).toBe(0);
  expect((await runCli(['g', 'resource', 'order-line-items'], app)).code).toBe(0);
  const long: string[] = [];

  for (const file of new Bun.Glob('{src,test}/**/*.ts').scanSync({ cwd: app })) {
    const lines = readFileSync(join(app, file), 'utf8').split('\n');

    lines.forEach((line, i) => {
      if (line.length > 100)
        long.push(`${relative(app, join(app, file))}:${i + 1} (${line.length})`);
    });
  }

  expect(long).toEqual([]);
});

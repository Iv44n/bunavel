// Where the release assembly may write (scripts/pack/utils/out-dir.ts): it replaces its output
// folder, so it refuses the repo, folders above it, the repo outside dist/, and folders that hold
// anything but a previous assembly; and the manifest's own guards. Run against a fake repo.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { packedManifest } from '../scripts/pack/utils/manifest';
import { assemble } from '../scripts/pack/assemble';
import { checkOut } from '../scripts/pack/utils/out-dir';
import type { Manifest } from '../scripts/pack/utils/workspace';
import { REPO, sh, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-pack-out-');
const repo = join(base, 'repo');

afterAll(cleanup);

mkdirSync(join(repo, 'packages', 'bunavel', 'src'), { recursive: true });
writeFileSync(join(repo, 'packages', 'bunavel', 'package.json'), '{"name":"bunavel"}');
writeFileSync(join(repo, 'packages', 'bunavel', 'src', 'index.ts'), '');

test('refuses the repo, folders above it, and the repo outside dist/', () => {
  expect(() => checkOut(repo, repo)).toThrow('the repo or a folder above it');
  expect(() => checkOut(repo, base)).toThrow('the repo or a folder above it');
  expect(() => checkOut(repo, '/')).toThrow('the repo or a folder above it');
  expect(() => checkOut(repo, join(repo, 'packages', 'bunavel'))).toThrow('only dist/');
  expect(() => checkOut(repo, join(repo, 'dist'))).toThrow('only dist/');
  expect(checkOut(repo, join(repo, 'dist', 'npm', 'bunavel'))).toBe(
    join(repo, 'dist', 'npm', 'bunavel'),
  );
});

test("refuses a file, another folder, and another checkout's source package", () => {
  const file = join(base, 'file');
  const other = join(base, 'other');
  // packages/bunavel of another checkout, or its node_modules/bunavel link: named bunavel too.
  const source = join(base, 'other-checkout', 'packages', 'bunavel');
  const linked = join(base, 'linked-bunavel');

  writeFileSync(file, 'x');
  mkdirSync(other);
  writeFileSync(join(other, 'package.json'), '{"name":"something-else"}');
  mkdirSync(join(source, 'src'), { recursive: true });
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({ name: 'bunavel', dependencies: { '@bunavel/core': 'workspace:*' } }),
  );
  symlinkSync(source, linked);

  expect(() => checkOut(repo, file)).toThrow('not a folder');
  expect(() => checkOut(repo, other)).toThrow('not empty and not a previous assembly');
  expect(() => checkOut(repo, source)).toThrow('not empty and not a previous assembly');
  expect(() => checkOut(repo, linked)).toThrow('not empty and not a previous assembly');
  expect(() => assemble(repo, source)).toThrow('not empty and not a previous assembly');
  expect(readdirSync(source).sort()).toEqual(['package.json', 'src']);
});

test('a failed assembly leaves the previous one in place, and nothing else behind', () => {
  const previous = join(base, 'previous');
  const marker = JSON.stringify({ name: 'bunavel', bunavel: { modules: {} } });

  mkdirSync(join(previous, 'src'), { recursive: true });
  writeFileSync(join(previous, 'package.json'), marker);
  expect(checkOut(repo, previous)).toBe(previous);

  // The fake repo has no README.md: the build fails part way.
  expect(() => assemble(repo, previous)).toThrow('no README.md');
  expect(readdirSync(previous).sort()).toEqual(['package.json', 'src']);
  expect(readdirSync(base).filter((f) => f.includes('staging'))).toEqual([]);
  // ...and a later run may still replace it.
  expect(checkOut(repo, previous)).toBe(previous);
});

test('the script rejects a bare --out, an empty --out= and unknown flags', async () => {
  const script = join(REPO, 'scripts/pack-bunavel.ts');

  const fail = async (args: string[]) => {
    const proc = Bun.spawnSync([process.execPath, script, ...args], { cwd: base, stderr: 'pipe' });

    return { code: proc.exitCode, err: proc.stderr.toString() };
  };

  expect(await fail(['--out'])).toEqual({ code: 1, err: expect.stringContaining('--out') });
  expect(await fail(['--out='])).toEqual({ code: 1, err: expect.stringContaining('--out needs') });
  expect(await fail(['--bogus'])).toEqual({ code: 1, err: expect.stringContaining('--bogus') });
  // --out=<dir> is the same as --out <dir>.
  await sh([process.execPath, script, `--out=${join(base, 'eq')}`], base);
  expect(existsSync(join(base, 'eq', 'package.json'))).toBe(true);
  // The bin keeps its executable mode.
  expect(statSync(join(base, 'eq', 'src', 'bin.ts')).mode & 0o111).not.toBe(0);
});

test('the manifest refuses internal dependencies and a staticPeers package with no entry', () => {
  const rootDir = join(repo, 'packages', 'bunavel');

  writeFileSync(join(rootDir, 'src', 'queue.ts'), "export * from '@bunavel/queue';\n");
  // A type-only mention on the root entry doesn't make it the queue's entry.
  writeFileSync(join(rootDir, 'src', 'index.ts'), "export type { Job } from '@bunavel/queue';\n");
  writeFileSync(join(rootDir, 'src', 'jobs.ts'), "export * from '@bunavel/queue';\n");
  const root = {
    name: 'bunavel',
    dir: rootDir,
    outSrc: 'src',
    manifest: {
      name: 'bunavel',
      version: '1.0.0',
      bin: { bunavel: './src/index.ts' },
      exports: { '.': './src/index.ts', './queue': './src/queue.ts' },
    },
  };

  const internal = (name: string, manifest: Partial<Manifest>) => {
    const short = name.slice('@bunavel/'.length);

    return new Map([
      [
        name,
        {
          name,
          dir: join(repo, 'packages', short),
          outSrc: `src/internal/${short}`,
          manifest: { name, version: '1.0.0', exports: { '.': './src/index.ts' }, ...manifest },
        },
      ],
    ]);
  };

  expect(() =>
    packedManifest(root, internal('@bunavel/cli', { dependencies: { picocolors: '^1.0.0' } })),
  ).toThrow('@bunavel/cli has dependencies (picocolors): make them peers');
  expect(() =>
    packedManifest(root, internal('@bunavel/cli', { bunavel: { staticPeers: ['x'] } })),
  ).toThrow("one bunavel entry must have export * from '@bunavel/cli' (found none)");
  expect(
    packedManifest(root, internal('@bunavel/queue', { bunavel: { staticPeers: ['bullmq'] } }))
      .bunavel,
  ).toEqual({
    modules: { 'src/internal/queue/index.ts': { staticPeers: ['bullmq'], entry: 'bunavel/queue' } },
  });

  const twice = {
    ...root.manifest,
    exports: { ...root.manifest.exports, './jobs': './src/jobs.ts' },
  };

  expect(() =>
    packedManifest(
      { ...root, manifest: twice },
      internal('@bunavel/queue', { bunavel: { staticPeers: ['bullmq'] } }),
    ),
  ).toThrow('(found bunavel/queue, bunavel/jobs)');
});

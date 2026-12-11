// Interrupted and concurrent runs: signals during a commit, a SIGKILL midway and the journal
// that undoes it, the workspace lock's stale-lock rules, config races, symlinks, and configs
// above a project boundary.
import { afterAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from '../packages/cli/src/config/load-config';
import { applyChanges, recoverInterrupted } from '../packages/cli/src/utils/commit';
import {
  contentHash,
  workspaceIdentity,
  type Journal,
  type Step,
} from '../packages/cli/src/utils/journal';
import { stateFile, withLock } from '../packages/cli/src/utils/lock';
import { Tree } from '../packages/cli/src/utils/tree';
import { BIN, REPO, runCli, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-cli-recovery-');

afterAll(cleanup);
const WORKER = join(REPO, 'test', 'fixtures', 'cli-commit-worker.ts');

let n = 0;

function project(files: Record<string, string>): string {
  const dir = join(base, `p${n++}`);

  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }

  return dir;
}

const worker = (...args: string[]) =>
  Bun.spawnSync([process.execPath, WORKER, ...args], { stdout: 'pipe', stderr: 'pipe' });

describe('a commit that is interrupted', () => {
  test('Ctrl-C while writing waits for the commit, then takes effect; no journal is left', () => {
    const dir = project({ 'src/a.ts': 'a', 'tsconfig.json': '{}' });
    const journal = join(base, `int-${n}.journal`);
    const run = worker('commit', dir, journal, 'int');

    expect(run.signalCode).toBe('SIGINT');
    expect(run.stdout.toString()).not.toContain('COMMITTED');
    expect(readFileSync(join(dir, 'tsconfig.json'), 'utf8')).toBe('{"changed":true}');
    expect(existsSync(join(dir, 'apps/x/src/a.ts'))).toBe(true);
    expect(existsSync(join(dir, 'new/file.txt'))).toBe(true);
    expect(readdirSync(dir).filter((f) => f.includes('.bunavel-'))).toEqual([]);
    // Removed before the held SIGINT was raised: the next run must not undo a finished commit.
    expect(existsSync(journal)).toBe(false);
    expect(existsSync(`${journal}.tmp`)).toBe(false); // written atomically, nothing left over
  });

  test('SIGKILL while writing: the next run undoes it from the journal', async () => {
    const dir = project({ 'src/a.ts': 'a', 'tsconfig.json': '{}' });
    const journal = join(base, `kill-${n}.journal`);

    expect(worker('commit', dir, journal, 'kill').signalCode).toBe('SIGKILL');
    expect(existsSync(join(dir, 'apps'))).toBe(true); // half done
    const message = await recoverInterrupted(journal, dir);

    expect(message).toContain('was interrupted while writing');
    expect(readdirSync(dir).sort()).toEqual(['src', 'tsconfig.json']);
    expect(readFileSync(join(dir, 'tsconfig.json'), 'utf8')).toBe('{}');
    expect(existsSync(journal)).toBe(false);
    expect(await recoverInterrupted(journal, dir)).toBeUndefined();
  });
});

describe('a real generate killed at its last write', () => {
  const killed = async (name: string) => {
    expect((await runCli(['new', name, '--skip-install', '--skip-git'], base)).code).toBe(0);
    const app = join(base, name);
    // app.module.ts is the last file written: every step is done, only the journal is left.
    const run = worker('generate', app, 'app.module.ts', 'g', 'service', 'cats');

    expect(run.signalCode).toBe('SIGKILL');
    expect(existsSync(stateFile(app, 'journal'))).toBe(true);

    return app;
  };

  test('the next generate undoes it but keeps the files edited since', async () => {
    const app = await killed(`k${n++}`);
    const service = join(app, 'src/cats/cats.service.ts');

    writeFileSync(service, `${readFileSync(service, 'utf8')}\n// the user's code\n`);
    const pkg = join(app, 'package.json');

    writeFileSync(pkg, readFileSync(pkg, 'utf8').replace('{', '{\n  "private": true,'));
    const r = await runCli(['g', 'service', 'dogs'], app);

    expect(r.code).toBe(0);
    expect(r.err).toContain('src/cats/cats.service.ts (edited since)');
    expect(readFileSync(service, 'utf8')).toContain("the user's code");
    expect(existsSync(join(app, 'src/cats/cats.service.spec.ts'))).toBe(false); // untouched: undone
    expect(readFileSync(pkg, 'utf8')).toContain('"private": true'); // never the commit's
    const module = readFileSync(join(app, 'src/app.module.ts'), 'utf8');

    expect(module).not.toContain('CatsService');
    expect(module).toContain('DogsService');
    expect(existsSync(stateFile(app, 'journal'))).toBe(false);
  });

  test('a project recreated at the same path is left alone', async () => {
    const name = `r${n++}`;
    const app = await killed(name);

    rmSync(app, { recursive: true });
    expect((await runCli(['new', name, '--skip-install', '--skip-git'], base)).code).toBe(0);
    const service = join(app, 'src/cats/cats.service.ts');

    mkdirSync(join(app, 'src/cats'));
    writeFileSync(service, 'mine');
    const r = await runCli(['g', 'service', 'dogs'], app);

    expect(r.code).toBe(0);
    expect(readFileSync(service, 'utf8')).toBe('mine');
    expect(existsSync(stateFile(app, 'journal'))).toBe(false);
  });
});

describe('recovery is verified and conservative', () => {
  /** A journal as a killed commit in `dir` would leave it. */
  const journalFor = (dir: string, steps: Step[], extra: Partial<Journal> = {}) => {
    const file = join(base, `j-${n++}.journal`);
    const journal: Journal = {
      version: 1,
      pid: 999_999,
      createdAt: Date.now(),
      ...workspaceIdentity(dir),
      total: steps.length + 1, // one step never happened: the commit was cut short
      temps: [],
      steps,
      ...extra,
    };

    writeFileSync(file, JSON.stringify(journal));

    return file;
  };

  const created = (path: string, content: string): Step => ({
    kind: 'create',
    path,
    hash: contentHash(content),
    done: true,
  });

  test('files edited since are left alone and named; untouched ones are undone', async () => {
    const dir = project({
      'src/cats/cats.service.ts': 'generated',
      'src/cats/cats.spec.ts': 'generated spec',
      'package.json': '{"user":"edit"}',
    });
    const file = journalFor(dir, [
      { kind: 'mkdir', dir: join(dir, 'src/cats'), done: true },
      created(join(dir, 'src/cats/cats.service.ts'), 'generated'),
      created(join(dir, 'src/cats/cats.spec.ts'), 'generated spec'),
      {
        kind: 'update',
        path: join(dir, 'package.json'),
        before: '{}',
        hash: contentHash('{"by":"commit"}'),
        done: true,
      },
    ]);

    writeFileSync(join(dir, 'src/cats/cats.service.ts'), 'generated + the user’s code');
    const message = await recoverInterrupted(file, dir);

    expect(message).toContain('src/cats/cats.service.ts (edited since)');
    expect(message).toContain('package.json (edited since)');
    expect(readFileSync(join(dir, 'src/cats/cats.service.ts'), 'utf8')).toContain('user');
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe('{"user":"edit"}');
    expect(existsSync(join(dir, 'src/cats/cats.spec.ts'))).toBe(false);
  });

  test('every planned step done: the commit finished, nothing is undone', async () => {
    const dir = project({ 'a.ts': 'a' });
    const file = journalFor(dir, [created(join(dir, 'a.ts'), 'a')], { total: 1 });

    expect(await recoverInterrupted(file, dir)).toBeUndefined();
    expect(existsSync(join(dir, 'a.ts'))).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  test('a folder deleted and recreated at the same path is not the journal’s workspace', async () => {
    const dir = project({ 'a.ts': 'a' });
    const file = journalFor(dir, [created(join(dir, 'a.ts'), 'a')]);

    rmSync(dir, { recursive: true });
    mkdirSync(dir);
    writeFileSync(join(dir, 'a.ts'), 'a'); // same name, same content: still not ours
    expect(await recoverInterrupted(file, dir)).toBeUndefined();
    expect(existsSync(join(dir, 'a.ts'))).toBe(true);
  });

  test('an old journal is reported, not acted on', async () => {
    const dir = project({ 'a.ts': 'a' });
    const file = journalFor(dir, [created(join(dir, 'a.ts'), 'a')], {
      createdAt: Date.now() - 11 * 60_000,
    });

    expect(await recoverInterrupted(file, dir)).toContain(
      'over 10 minutes ago, so nothing was undone. Check: a.ts',
    );
    expect(existsSync(join(dir, 'a.ts'))).toBe(true);
  });

  test('paths outside the workspace are refused', async () => {
    const dir = project({ 'a.ts': 'a' });
    const outside = project({ 'b.ts': 'b' });
    const file = journalFor(dir, [created(join(outside, 'b.ts'), 'b')]);

    expect(await recoverInterrupted(file, dir)).toContain('(outside the workspace)');
    expect(existsSync(join(outside, 'b.ts'))).toBe(true);
  });

  test('a file written through a symlink to outside the workspace', async () => {
    const dir = project({ 'a.ts': 'a' });
    const outside = project({ 'shared.json': '{"by":"commit"}', 'other.json': '{"by":"commit"}' });
    const link = join(dir, 'shared.json');

    symlinkSync(join(outside, 'shared.json'), link);
    const step = (): Step => ({
      kind: 'update',
      path: realpathSync(join(outside, 'shared.json')),
      link,
      before: '{}',
      hash: contentHash('{"by":"commit"}'),
      done: true,
    });

    // Still pointing there, still as written: restored.
    expect(await recoverInterrupted(journalFor(dir, [step()]), dir)).toContain('were undone');
    expect(readFileSync(join(outside, 'shared.json'), 'utf8')).toBe('{}');
    // The link now points elsewhere: left alone, with the reason.
    writeFileSync(join(outside, 'shared.json'), '{"by":"commit"}');
    rmSync(link);
    symlinkSync(join(outside, 'other.json'), link);
    const message = await recoverInterrupted(journalFor(dir, [step()]), dir);

    expect(message).toContain('shared.json (written through a symlink to ');
    expect(message).toContain('restore by hand)');
    expect(readFileSync(join(outside, 'shared.json'), 'utf8')).toBe('{"by":"commit"}');
  });

  test('a corrupt journal: leftover temp files are removed and listed', async () => {
    const dir = project({ 'src/a.ts': 'a', 'src/a.ts.bunavel-4242.tmp': 'half' });
    const file = join(base, `corrupt-${n++}.journal`);

    writeFileSync(file, '{"pid":');
    const message = await recoverInterrupted(file, dir);

    expect(message).toContain('Removed a corrupt bunavel journal');
    expect(message).toContain('src/a.ts.bunavel-4242.tmp');
    expect(message).toContain('check the project');
    expect(existsSync(join(dir, 'src/a.ts.bunavel-4242.tmp'))).toBe(false);
    expect(readFileSync(join(dir, 'src/a.ts'), 'utf8')).toBe('a');
  });

  test('a corrupt journal is removed with a warning, and generate still works', async () => {
    const r0 = await runCli(['new', `c${n}`, '--skip-install', '--skip-git'], base);

    expect(r0.code).toBe(0);
    const app = join(base, `c${n++}`);
    const journal = stateFile(app, 'journal');

    try {
      writeFileSync(journal, '{}');
      const r = await runCli(['g', 'service', 'cats'], app);

      expect(r.code).toBe(0);
      expect(r.err).toContain('Removed a corrupt bunavel journal');
      expect(existsSync(journal)).toBe(false);
      // And a valid one for this workspace is undone before generating.
      writeFileSync(join(app, 'stray.txt'), 'x');
      const valid: Journal = {
        version: 1,
        pid: 999_999,
        createdAt: Date.now(),
        ...workspaceIdentity(app),
        total: 2,
        temps: [],
        steps: [created(join(app, 'stray.txt'), 'x')],
      };

      writeFileSync(journal, JSON.stringify(valid));
      expect((await runCli(['g', 'service', 'dogs'], app)).err).toContain(
        'its 1 step(s) were undone',
      );
      expect(existsSync(join(app, 'stray.txt'))).toBe(false);
    } finally {
      rmSync(journal, { force: true });
    }
  });
});

test('a file to be created that appears meanwhile is never overwritten', async () => {
  const dir = project({ 'keep.txt': 'k' });
  const journal = join(base, `appear-${n++}.journal`);
  const run = applyChanges({
    moves: [],
    changes: [
      { kind: 'create', path: join(dir, 'a.txt'), content: 'a' },
      { kind: 'create', path: join(dir, 'b.txt'), content: 'generated' },
    ],
    place: async (temp, path) => {
      await rename(temp, path);

      if (path.endsWith('a.txt')) writeFileSync(join(dir, 'b.txt'), 'the user’s'); // after the tree was built
    },
    journal,
    root: dir,
  });

  await expect(run).rejects.toThrow('b.txt appeared meanwhile; nothing was changed');
  expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('the user’s');
  expect(existsSync(join(dir, 'a.txt'))).toBe(false);
  expect(readdirSync(dir).sort()).toEqual(['b.txt', 'keep.txt']);
  expect(existsSync(journal)).toBe(false);
});

describe('the workspace lock', () => {
  test('a stale lock (dead owner, old, or empty and old) is taken over by exactly one', async () => {
    const root = project({ 'package.json': '{}' });
    const lock = stateFile(root, 'lock');

    writeFileSync(lock, '999999');
    const log = join(root, 'log.txt');

    writeFileSync(log, '');
    const runs = Array.from({ length: 12 }, () =>
      Bun.spawn([process.execPath, WORKER, 'lock', root, log], { stderr: 'pipe' }),
    );

    expect(await Promise.all(runs.map((p) => p.exited))).toEqual(Array(12).fill(0));
    const lines = readFileSync(log, 'utf8').trim().split('\n');

    expect(lines).toHaveLength(24);

    for (let i = 0; i < lines.length; i += 2) {
      expect(lines[i + 1]).toBe(lines[i]!.replace('start', 'end')); // never interleaved
    }

    expect(existsSync(lock)).toBe(false); // the last holder removed it
  }, 60_000);

  test('age and emptiness', async () => {
    const root = project({ 'package.json': '{}' });
    const lock = stateFile(root, 'lock');
    const old = new Date(Date.now() - 120_000);

    writeFileSync(lock, String(process.pid)); // a live owner, but far too old
    utimesSync(lock, old, old);
    expect(await withLock(root, async () => 'old taken', 1000)).toBe('old taken');
    writeFileSync(lock, '');
    utimesSync(lock, old, old);
    expect(await withLock(root, async () => 'empty taken', 1000)).toBe('empty taken');
    writeFileSync(lock, ''); // empty and fresh: someone is between creating and writing it

    try {
      await expect(withLock(root, async () => 'no', 200)).rejects.toThrow('holds');
    } finally {
      rmSync(lock, { force: true });
    }
  });

  test('a stale lock that can never be taken still times out', async () => {
    const root = project({ 'package.json': '{}' });
    const lock = stateFile(root, 'lock');

    writeFileSync(lock, '999999'); // dead owner: stale
    writeFileSync(`${lock}.steal`, String(process.pid)); // but another steal is (forever) running

    try {
      await expect(withLock(root, async () => 'no', 200)).rejects.toThrow('holds');
    } finally {
      rmSync(lock, { force: true });
      rmSync(`${lock}.steal`, { force: true });
    }
  }, 5_000);

  test('keyed on the real path', () => {
    const root = project({ 'package.json': '{}' });

    symlinkSync(root, join(base, `link${n}`));
    expect(stateFile(join(base, `link${n}`), 'lock')).toBe(stateFile(root, 'lock'));
  });
});

test('8 concurrent generate app runs: every app ends up in the config', async () => {
  expect((await runCli(['new', `m${n}`, '--skip-install', '--skip-git'], base)).code).toBe(0);
  const app = join(base, `m${n++}`);
  const runs = Array.from({ length: 8 }, (_, i) =>
    Bun.spawn([process.execPath, BIN, 'g', 'app', `a${i}`], {
      cwd: app,
      stdout: 'ignore',
      stderr: 'pipe',
    }),
  );

  expect(await Promise.all(runs.map((p) => p.exited))).toEqual(Array(8).fill(0));
  const config = (await loadConfig(app)).config;

  expect(Object.keys(config.projects!).sort()).toEqual(
    [`m${n - 1}`, ...Array.from({ length: 8 }, (_, i) => `a${i}`)].sort(),
  );
}, 60_000);

test('an update through a symlink writes the target and keeps the link', async () => {
  const dir = project({ 'real/app.module.ts': 'old' });

  symlinkSync(join(dir, 'real', 'app.module.ts'), join(dir, 'app.module.ts'));
  const tree = new Tree(dir);

  await tree.overwrite(join(dir, 'app.module.ts'), 'new');
  await tree.commit();
  expect(lstatSync(join(dir, 'app.module.ts')).isSymbolicLink()).toBe(true);
  expect(readFileSync(join(dir, 'real', 'app.module.ts'), 'utf8')).toBe('new');
});

test('a broken config above a project boundary is ignored, not fatal', async () => {
  for (const config of [
    "throw new Error('not mine');\n",
    "export default { sourceRot: 'typo' };\n",
  ]) {
    const parent = project({ 'bunavel.config.ts': config, 'inner/package.json': '{}' });
    const inner = join(parent, 'inner');

    expect(await loadConfig(inner)).toEqual({ root: inner, config: {} });
  }
});

test('build.assets globs skip the output folder and node_modules', async () => {
  const root = project({
    'package.json': '{}',
    'bunavel.json': JSON.stringify({ build: { assets: ['**/*.txt'] } }),
    'src/main.ts': '',
    'a.txt': 'a',
    'node_modules/x/b.txt': 'b',
  });

  for (let i = 0; i < 2; i++) expect((await runCli(['build'], root)).code).toBe(0);

  const out = [...new Bun.Glob('**/*').scanSync({ cwd: join(root, 'dist') })].sort();

  expect(out).toEqual(['a.txt', 'main.js']);
});

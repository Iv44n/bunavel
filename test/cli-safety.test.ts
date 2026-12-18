// What protects a project from the CLI: all-or-nothing writes, a lock for concurrent generate
// runs, argv parsing, and `start`'s env files and signals.
import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseCommandArgs } from '../packages/cli/src/cli';
import { buildCommand } from '../packages/cli/src/commands/build.command';
import { startCommand } from '../packages/cli/src/commands/start.command';
import { bunDotenv, childEnv } from '../packages/cli/src/utils/env';
import { Tree } from '../packages/cli/src/utils/tree';
import { BIN, runCli, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-cli-safety-');

afterAll(cleanup);

let n = 0;

function project(files: Record<string, string>): string {
  const dir = join(base, `p${n++}`);

  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }

  return dir;
}

async function newApp(): Promise<string> {
  const name = `app${n++}`;

  expect((await runCli(['new', name, '--skip-install', '--skip-git'], base)).code).toBe(0);

  return join(base, name);
}

const snapshot = (dir: string) =>
  [...new Bun.Glob('**/*').scanSync({ cwd: dir, dot: true })]
    .sort()
    .map((f) => `${f}:${Bun.hash(readFileSync(join(dir, f))).toString(16)}`);

describe('Tree.commit is all or nothing', () => {
  class FailingTree extends Tree {
    calls = 0;
    protected override async place(temp: string, path: string) {
      if (++this.calls === 2) throw new Error('disk full');

      await super.place(temp, path);
    }
  }

  test('a failure midway undoes the moves, writes and new folders', async () => {
    const dir = project({ 'src/a.ts': 'a', 'tsconfig.json': '{}', 'keep.txt': 'k' });
    const before = snapshot(dir);
    const tree = new FailingTree(dir);

    tree.move(join(dir, 'src'), join(dir, 'apps', 'x', 'src'));
    await tree.overwrite(join(dir, 'tsconfig.json'), '{"changed":true}');
    tree.create(join(dir, 'apps', 'x', 'tsconfig.app.json'), '{}');
    tree.create(join(dir, 'new', 'deep', 'file.txt'), 'x');
    await expect(tree.commit()).rejects.toThrow(
      'Writing failed, so nothing was changed: disk full',
    );
    expect(snapshot(dir)).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual(['keep.txt', 'src', 'tsconfig.json']);
  });

  test('generate app with a read-only tsconfig.json: refused before anything moves', async () => {
    const app = await newApp();

    chmodSync(join(app, 'tsconfig.json'), 0o444);
    const before = snapshot(app);
    const r = await runCli(['g', 'app', 'admin'], app);

    expect(r.code).toBe(1);
    expect(r.err).toContain("Nothing was changed: tsconfig.json (file) isn't writable");
    expect(snapshot(app)).toEqual(before);
    chmodSync(join(app, 'tsconfig.json'), 0o644);
  });

  test('read-only config or package.json: refused the same way', async () => {
    const app = await newApp();

    chmodSync(join(app, 'bunavel.config.ts'), 0o444);
    expect((await runCli(['g', 'app', 'admin'], app)).err).toContain('bunavel.config.ts (file)');
    chmodSync(join(app, 'bunavel.config.ts'), 0o644);
    chmodSync(join(app, 'package.json'), 0o444);
    const before = snapshot(app);

    expect((await runCli(['g', 'lib', 'shared'], app)).err).toContain('package.json (file)');
    expect(snapshot(app)).toEqual(before);
    chmodSync(join(app, 'package.json'), 0o644);
  });

  test('updated files keep their mode', async () => {
    const dir = project({ 'run.sh': 'old' });

    chmodSync(join(dir, 'run.sh'), 0o755);
    const tree = new Tree(dir);

    await tree.overwrite(join(dir, 'run.sh'), 'new');
    await tree.commit();
    expect(statSync(join(dir, 'run.sh')).mode & 0o777).toBe(0o755);
  });
});

test('20 concurrent generate runs: every service registered', async () => {
  const app = await newApp();
  const runs = Array.from({ length: 20 }, (_, i) =>
    Bun.spawn([process.execPath, BIN, 'g', 'service', `s${i}`, '--no-spec'], {
      cwd: app,
      stdout: 'ignore',
      stderr: 'pipe',
    }),
  );

  expect(await Promise.all(runs.map((p) => p.exited))).toEqual(Array(20).fill(0));
  const mod = await Bun.file(join(app, 'src', 'app.module.ts')).text();

  for (let i = 0; i < 20; i++) {
    expect(mod).toContain(`import { S${i}Service } from './s${i}/s${i}.service';`);
    expect(mod).toMatch(new RegExp(`providers: \\[[^\\]]*\\bS${i}Service\\b`));
  }
}, 60_000);

describe('argv', () => {
  const start = (...argv: string[]) => parseCommandArgs(startCommand, argv, '/x');
  const build = (...argv: string[]) => parseCommandArgs(buildCommand, argv, '/x');

  test('combined short flags', () => {
    expect(start('-wd').values).toMatchObject({ watch: true, debug: '' });
    expect(start('-wd', '9229').values).toMatchObject({ watch: true, debug: '9229' });
  });

  test('optional values: attached, space-separated, or bare', () => {
    expect(start('--debug', '9229').values.debug).toBe('9229');
    expect(start('--debug', '127.0.0.1:9229').values.debug).toBe('127.0.0.1:9229');
    expect(start('--debug=0.0.0.0:6499').values.debug).toBe('0.0.0.0:6499');
    const named = start('--debug', 'api');

    expect([named.values.debug, named.positionals]).toEqual(['', ['api']]);
    expect(build('--sourcemap', 'external').values.sourcemap).toBe('external');
    const bare = build('--sourcemap', 'admin');

    expect([bare.values.sourcemap, bare.positionals]).toEqual(['linked', ['admin']]);
  });

  test('unknown letters are not split', () => {
    expect(() => start('-wz')).toThrow();
  });
});

describe('start: env files', () => {
  test('what the child inherits', () => {
    const dir = project({ '.env': 'FROM_DOT=dot\nSHELL_WINS=dot\nEXP=${FROM_DOT}!\n' });
    const shell = { FROM_DOT: 'dot', SHELL_WINS: 'shell', EXP: 'dot!', OTHER: '1' };

    // Started as `bun bin.ts`: values exactly as Bun loads them from .env (expanded ones
    // included) are left out; a differing shell value stays.
    expect(childEnv(dir, shell, [])).toEqual({ SHELL_WINS: 'shell', OTHER: '1' });
    // A `${VAR}` that resolved against the shell differs from Bun's own reading: it stays.
    const viaShell = project({ '.env': 'URL=${HOST}/x\n' });

    expect(childEnv(viaShell, { HOST: 'prod', URL: 'prod/x' }, [])).toEqual({
      HOST: 'prod',
      URL: 'prod/x',
    });
    // Through the bin's `--no-env-file` shebang nothing was loaded: everything passes on.
    expect(childEnv(dir, shell, ['--no-env-file'])).toEqual(shell);
  });

  /** The environment a real `bun` started in `dir` gets, with `extra` from the shell. */
  const bunLoads = (dir: string, extra: Record<string, string> = {}) => {
    const r = Bun.spawnSync(
      [process.execPath, '-e', 'process.stdout.write(JSON.stringify(process.env))'],
      { cwd: dir, env: { ...extra } },
    );

    return JSON.parse(r.stdout.toString()) as Record<string, string>;
  };

  test('strips exactly what Bun loads, whatever its parser does', () => {
    const dir = project({ '.env': 'A=x#y\nB="a\\nb"\nC=\'m\nl\'\nD=${A}!\n' });
    const parent = { ...bunLoads(dir), KEEP: '1' };

    // `B="a\nb"` used to be compared as the literal `a\nb` and leaked past --env-file.
    expect(childEnv(dir, parent, [])).toEqual({ KEEP: '1' });
  });

  test('a NODE_ENV set in .env is stripped, and its mode files are the default ones', () => {
    const dir = project({
      '.env': 'NODE_ENV=production\n',
      '.env.development': 'X=dev\n',
      '.env.production': 'X=prod\n',
    });
    const parent: Record<string, string> = { ...bunLoads(dir), KEEP: '1' };

    expect(parent.X).toBe('dev');
    expect(childEnv(dir, parent, [])).toEqual({ KEEP: '1' });
  });

  test('a mode from the shell picks the files and stays', () => {
    const dir = project({ '.env': 'X=base\n', '.env.production': 'X=prod\n' });

    for (const k of ['NODE_ENV', 'BUN_ENV']) {
      const parent = bunLoads(dir, { [k]: 'production' });

      expect(parent.X).toBe('prod');
      expect(childEnv(dir, parent, [])).toEqual({ [k]: 'production' });
    }

    // Only a mode file, no `.env`: still probed.
    const only = project({ '.env.production': 'Y=1\n' });

    expect(childEnv(only, bunLoads(only, { BUN_ENV: 'production' }), [])).toEqual({
      BUN_ENV: 'production',
    });
  });

  test('the shell and .env set the same mode: its files are compared, the equal mode is stripped', () => {
    const dir = project({
      '.env': 'NODE_ENV=production\nBASE=1\n',
      '.env.development': 'X=dev\n',
      '.env.production': 'X=prod\n',
    });
    const parent: Record<string, string> = {
      ...bunLoads(dir, { NODE_ENV: 'production' }),
      KEEP: '1',
    };

    expect(parent.X).toBe('prod');
    // Indistinguishable from .env alone setting it: stripped like any value the files load.
    expect(childEnv(dir, parent, [])).toEqual({ KEEP: '1' });
  });

  test('only .env sets NODE_ENV, with no mode files: stripped', () => {
    const dir = project({ '.env': 'NODE_ENV=development\nA=1\n' });

    expect(childEnv(dir, bunLoads(dir), [])).toEqual({});
  });

  test('shell overrides of mode-file values do not hide what the mode files loaded', () => {
    const dir = project({
      '.env': 'A=1\n',
      '.env.production': 'PORT=3000\nDEBUG=0\nSECRET=x\n',
    });
    const parent = bunLoads(dir, { NODE_ENV: 'production', PORT: '4000', DEBUG: '1' });

    expect(parent.SECRET).toBe('x');
    expect(childEnv(dir, parent, [])).toEqual({
      NODE_ENV: 'production',
      PORT: '4000',
      DEBUG: '1',
    });
  });

  test('BUN_ENV alongside NODE_ENV gives the same answer for NODE_ENV', () => {
    const dir = project({ '.env': 'NODE_ENV=production\nA=1\n', '.env.production': 'X=prod\n' });

    expect(childEnv(dir, bunLoads(dir, { NODE_ENV: 'production' }), [])).toEqual({});
    expect(
      childEnv(dir, bunLoads(dir, { BUN_ENV: 'production', NODE_ENV: 'production' }), []),
    ).toEqual({ BUN_ENV: 'production' });
  });

  test('a mode variable set by a mode file is stripped', () => {
    const dir = project({ '.env.production': 'BUN_ENV=production\nY=1\n' });
    const parent = bunLoads(dir, { NODE_ENV: 'production' });

    expect(parent.BUN_ENV).toBe('production');
    expect(childEnv(dir, parent, [])).toEqual({ NODE_ENV: 'production' });
  });

  test('no usable temp dir: warns and passes everything on', () => {
    const dir = project({ '.env': 'A=1\n' });
    const saved = process.env.TMPDIR;
    const warnings: string[] = [];

    process.env.TMPDIR = join(dir, 'missing');

    try {
      expect(childEnv(dir, { A: '1' }, [], (t) => warnings.push(t))).toEqual({ A: '1' });
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }

    expect(warnings).toHaveLength(1);
  });

  test("the app's preloads don't run in the probe", () => {
    const dir = project({
      '.env': 'A=1\n',
      'bunfig.toml': 'preload = ["./pre.ts"]\n',
      // Would hang the probe, print into its output and change what it reports.
      'pre.ts':
        'setInterval(() => {}, 1000);\nconsole.log("hi");\nprocess.env.A = "2";\nprocess.env.TZ = "UTC";\n',
    });

    expect(bunDotenv(dir)).toEqual({ A: '1' });
    expect(childEnv(dir, { A: '1', TZ: 'UTC' }, [])).toEqual({ TZ: 'UTC' });
  });

  test('no .env at all: no probe, nothing removed', () => {
    expect(childEnv(project({}), { A: '1' }, [])).toEqual({ A: '1' });
  });

  const app = () =>
    project({
      'package.json': '{"name":"envapp"}',
      'src/main.ts': 'console.log(`WHO=${process.env.WHO}`);\n',
      '.env': 'WHO=dotenv\n',
      'other.env': 'WHO=other\n',
    });
  const start = async (cwd: string, ...args: string[]) =>
    runStart([process.execPath, BIN], cwd, {}, args);

  const runStart = async (
    cmd: string[],
    cwd: string,
    env: Record<string, string>,
    args: string[],
  ) => {
    const p = Bun.spawn([...cmd, 'start', ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);

    return { out: out + err, code };
  };

  test('--env-file replaces .env, as with bun --env-file; relative to the cwd', async () => {
    const dir = app();

    expect((await start(dir)).out).toContain('WHO=dotenv');
    expect((await start(dir, '--env-file', 'other.env')).out).toContain('WHO=other');
    const direct = await runStart([BIN], dir, {}, ['--env-file', 'other.env']);

    expect(direct.out).toContain('WHO=other');
    expect((await start(join(dir, 'src'), '--env-file', '../other.env')).out).toContain(
      'WHO=other',
    );
    const missing = await start(dir, '--env-file', 'nope.env');

    expect([missing.code, missing.out.includes('Env file not found: nope.env')]).toEqual([1, true]);
  }, 30_000);

  test('a variable set in the shell is never dropped, even when .env expands one', async () => {
    const dir = project({
      'package.json': '{"name":"envapp2"}',
      'src/main.ts': 'console.log(`WHO=${process.env.WHO}`);\n',
      '.env': 'WHO=${HOME}-from-dotenv\n',
    });

    // Executed through its shebang (as the .bin link, bunx and bun run do), and as `bun bin.ts`.
    for (const cmd of [[BIN], [process.execPath, BIN]]) {
      expect((await runStart(cmd, dir, { WHO: 'shell' }, [])).out).toContain('WHO=shell');
    }

    expect((await runStart([BIN], dir, {}, [])).out).toContain(
      `WHO=${process.env.HOME}-from-dotenv`,
    );
  }, 30_000);

  test('a SIGINT sent to the CLI alone (no terminal) reaches the app', async () => {
    const dir = project({
      'package.json': '{"name":"sigapp"}',
      'src/main.ts':
        "process.on('SIGINT', () => { console.log('GOT SIGINT'); process.exit(0); });\nconsole.log('READY');\nsetInterval(() => {}, 1000);\n",
    });
    const cli = Bun.spawn([process.execPath, BIN, 'start'], {
      cwd: dir,
      stdin: 'pipe',
      stdout: 'pipe',
    });
    const reader = cli.stdout.getReader();
    let text = '';

    while (!text.includes('READY')) text += new TextDecoder().decode((await reader.read()).value);

    cli.kill('SIGINT');
    const code = await Promise.race([cli.exited, Bun.sleep(5000).then(() => 'timeout')]);

    while (true) {
      const { value, done } = await reader.read();

      if (done) break;

      text += new TextDecoder().decode(value);
    }

    expect([code, text.includes('GOT SIGINT')]).toEqual([0, true]);

    if (code === 'timeout') cli.kill('SIGKILL');
  }, 30_000);
});

test('new: scoped names, a file in the way, no nested git repository', async () => {
  const r = await runCli(['new', '@acme/shop', '--skip-install', '--skip-git'], base);

  expect(r.code).toBe(0);
  expect((await Bun.file(join(base, 'shop', 'package.json')).json()).name).toBe('@acme/shop');
  writeFileSync(join(base, 'afile'), '');
  const file = await runCli(['new', 'afile', '--skip-install', '--skip-git'], base);

  expect([file.code, file.err]).toEqual([
    1,
    `${join(base, 'afile')} already exists and is a file.`,
  ]);
  const repo = project({ 'README.md': '' });

  await Bun.$`git init --quiet`.cwd(repo).quiet();
  const inner = await runCli(['new', 'inner', '--skip-install'], repo);

  expect(inner.out).toContain('Inside an existing git repository: skipped git init.');
  expect(existsSync(join(repo, 'inner', '.git'))).toBe(false);
});

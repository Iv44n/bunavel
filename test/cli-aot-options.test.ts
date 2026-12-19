// `bunavel build --aot` options: `--no-aot` over a config that turns AOT on, which targets name
// this machine, the Windows executable name, negatable flags, and JSON reports on stdout.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  LoadedConfig,
  ResolvedProject,
} from '../packages/cli/src/interfaces/config.interface';
import {
  attributed,
  hostIsMusl,
  hostTarget,
  isHostTarget,
  type AotCompileOptions,
} from '../packages/cli/src/utils/aot';
import { buildPlan } from '../packages/cli/src/utils/build-plan';
import { log, progressToStderr, setSink } from '../packages/cli/src/utils/logger';
import { runCli, tempDir } from './fixtures/cli-harness';

const { dir: root, cleanup } = tempDir('bunavel-cli-aot-options-');

afterAll(cleanup);
mkdirSync(join(root, 'src'), { recursive: true });
writeFileSync(join(root, 'package.json'), '{}');
writeFileSync(join(root, 'src', 'main.ts'), '');

const loaded: LoadedConfig = { root, config: {} };
const entry = join(root, 'src', 'main.ts');
const project = (build: ResolvedProject['build'] = {}): ResolvedProject => ({
  name: 'demo',
  type: 'app',
  root,
  sourceRoot: join(root, 'src'),
  entryPath: entry,
  build,
});

describe('--no-aot over a config that turns AOT on', () => {
  const config = {
    aot: true,
    aotHarden: ['proof-checks' as const],
    aotOrder: ['app.order'],
    aotRecordOrder: true,
    explain: 'text' as const,
    trim: true,
  };

  test("drops the config's AOT-only options (and trim without an executable)", () => {
    const { options } = buildPlan(loaded, project(config), entry, { aot: false });

    expect(options.compile).toBeUndefined();
    expect(options.outdir).toBe(join(root, 'dist'));
  });

  test('keeps trim when the config still builds an executable', () => {
    const build: ResolvedProject['build'] = { ...config, compile: true };
    const { options } = buildPlan(loaded, project(build), entry, { aot: false });

    expect(options.compile as AotCompileOptions).toEqual({
      outfile: join(root, 'dist', 'demo'),
      autoloadDotenv: true,
      autoloadBunfig: true,
      trim: true,
    });
  });

  test('still refuses an AOT-only flag passed with it', () => {
    expect(() =>
      buildPlan(loaded, project(config), entry, { aot: false, aotHarden: ['proof-checks'] }),
    ).toThrow('--aot-harden only applies with --aot.');
  });
});

describe('AOT off, with AOT-only options in the config', () => {
  const root_ = {
    aotHarden: ['proof-checks' as const],
    aotOrder: ['app.order'],
    aotRecordOrder: true,
  };

  test('a monorepo project with aot: false under a root that sets them builds', () => {
    const { options } = buildPlan(loaded, project({ ...root_, aot: false }), entry, {});

    expect(options.compile).toBeUndefined();
  });

  test('without aot at all they wait for a run with --aot, which takes them', () => {
    expect(buildPlan(loaded, project(root_), entry, {}).options.compile).toBeUndefined();
    const { options } = buildPlan(loaded, project(root_), entry, { aot: true });

    expect(options.compile as AotCompileOptions).toMatchObject({
      aot: true,
      aotHarden: ['proof-checks'],
      aotOrder: [join(root, 'app.order')],
      aotRecordOrder: true,
    });
  });
});

describe('--aot and compile turned off', () => {
  test('--aot --no-compile is refused', () => {
    expect(() => buildPlan(loaded, project(), entry, { aot: true, compile: false })).toThrow(
      '--aot builds an executable, but --no-compile turns that off.',
    );
  });

  test("a config's aot: true doesn't override --no-compile or a project's compile: false", () => {
    expect(() => buildPlan(loaded, project({ aot: true }), entry, { compile: false })).toThrow(
      '--no-compile turns that off',
    );
    expect(() => buildPlan(loaded, project({ aot: true, compile: false }), entry, {})).toThrow(
      'the config sets compile: false turns that off',
    );
  });
});

test('hostIsMusl() asks the running Bun (its process report), not files on disk', () => {
  const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
  const expected = process.platform === 'linux' && report.header?.glibcVersionRuntime === undefined;

  expect(hostIsMusl()).toBe(expected);
});

test('--all with a JSON report: each line names its app', () => {
  expect(JSON.parse(attributed('{"rank":1,"level":"warn"}', 'api'))).toEqual({
    app: 'api',
    rank: 1,
    level: 'warn',
  });
  expect(JSON.parse(attributed('not json', 'api'))).toEqual({ app: 'api', line: 'not json' });
});

describe('this machine as a target', () => {
  const host = hostTarget();

  test('CPU variants of this machine are this machine', () => {
    expect(isHostTarget('bun')).toBe(true);
    expect(isHostTarget(host)).toBe(true);
    expect(isHostTarget(`${host}-baseline`)).toBe(true);
    expect(isHostTarget(`${host}-modern`)).toBe(true);
    expect(isHostTarget(host === 'bun-linux-x64' ? 'bun-darwin-arm64' : 'bun-linux-x64')).toBe(
      false,
    );
  });

  test('the libc must be the one this machine runs', () => {
    expect(isHostTarget(`${host}-musl`, true)).toBe(true);
    expect(isHostTarget(`${host}-musl`, false)).toBe(false);
    expect(isHostTarget(`${host}-baseline-glibc`, false)).toBe(true);
    expect(isHostTarget(`${host}-glibc`, true)).toBe(false);
  });
});

test('on Windows, the executable for the default target ends in .exe', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

  Object.defineProperty(process, 'platform', { value: 'win32' });

  try {
    const { output } = buildPlan(loaded, project(), entry, { compile: true });

    expect(output).toBe(join(root, 'dist', 'demo.exe'));
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

test('--no-aot, --no-bytecode and --no-trim show in help and completion', async () => {
  const help = await runCli(['build', '--help'], root, { columns: 200 });

  for (const name of ['aot', 'bytecode', 'trim']) expect(help.out).toContain(`--[no-]${name}`);

  const complete = await runCli(['__complete', 'build', '--no-'], root);

  for (const name of ['aot', 'bytecode', 'trim']) expect(complete.out).toContain(`--no-${name}`);
});

test('progressToStderr() keeps stdout for log.data() alone', () => {
  const out: string[] = [];
  const err: string[] = [];
  const restore = setSink({ out: (t) => out.push(t), err: (t) => err.push(t), color: false });

  try {
    const undo = progressToStderr();

    log.info('Built demo');
    log.success('done');
    log.data('{"rank":1}');
    undo();
    log.info('after');
  } finally {
    restore();
  }

  expect(out).toEqual(['{"rank":1}', 'after']);
  expect(err).toEqual(['Built demo', 'done']);
});

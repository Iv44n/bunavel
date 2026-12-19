// `bunavel build --aot` (experimental): the Bun.build options it derives, the combinations it
// refuses, the config fields, the explain report it reads from the build, and the message a Bun
// without the compiler gets. test/cli-aot-build.test.ts builds and runs a real app.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateConfig } from '../packages/cli/src/config/validate-config';
import type {
  BuildFlags,
  LoadedConfig,
  ResolvedProject,
} from '../packages/cli/src/interfaces/config.interface';
import {
  AOT_MIN_BUN,
  aotFailureHint,
  bunSupportsAot,
  hostTarget,
  launcherBun,
  splitExplain,
  requireAot,
  type AotCompileOptions,
} from '../packages/cli/src/utils/aot';
import { buildPlan } from '../packages/cli/src/utils/build-plan';
import { runCli, tempDir } from './fixtures/cli-harness';

const { dir: root, cleanup } = tempDir('bunavel-cli-aot-');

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
const plan = (flags: BuildFlags, build?: ResolvedProject['build']) =>
  buildPlan(loaded, project(build), entry, flags);

const refused = (flags: BuildFlags, build?: ResolvedProject['build']) => {
  try {
    plan(flags, build);
  } catch (error) {
    return (error as Error).message;
  }

  throw new Error('expected an error');
};

describe('buildPlan with --aot', () => {
  test('implies --compile and adds compile.aot', () => {
    const { options, output } = plan({ aot: true });

    expect(options.compile as AotCompileOptions).toEqual({
      outfile: join(root, 'dist', 'demo'),
      autoloadDotenv: true,
      autoloadBunfig: true,
      aot: true,
    });
    expect(options.bytecode).toBeUndefined();
    expect(options.outdir).toBeUndefined();
    expect(output).toBe(join(root, 'dist', 'demo'));
  });

  test('passes --aot-harden, --aot-order, --aot-record-order and --trim through', () => {
    const { options } = plan({
      aot: true,
      aotHarden: ['proof-checks', 'bounds-checks'],
      aotOrder: ['startup.order', '/abs/other.order'],
      aotRecordOrder: true,
      trim: true,
    });

    expect(options.compile as AotCompileOptions).toEqual({
      outfile: join(root, 'dist', 'demo'),
      autoloadDotenv: true,
      autoloadBunfig: true,
      aot: true,
      aotHarden: ['proof-checks', 'bounds-checks'],
      // Config paths are relative to the workspace root; flags arrive absolute.
      aotOrder: [join(root, 'startup.order'), '/abs/other.order'],
      aotRecordOrder: true,
      trim: true,
    });
  });

  test('from the config, and a flag turns it off', () => {
    expect(plan({}, { aot: true }).options.compile).toMatchObject({ aot: true });
    expect(plan({ aot: false }, { aot: true }).options.compile).toBeUndefined();
  });

  test('--trim needs an executable, but not --aot', () => {
    expect(plan({ compile: true, trim: true }).options.compile as AotCompileOptions).toEqual({
      outfile: join(root, 'dist', 'demo'),
      autoloadDotenv: true,
      autoloadBunfig: true,
      trim: true,
    });
    expect(refused({ trim: true })).toBe('--trim needs --compile (or --aot).');
  });

  test('refuses --bytecode, from a flag or the config', () => {
    expect(refused({ aot: true, bytecode: true })).toContain("--aot and --bytecode don't combine");
    expect(refused({ aot: true }, { bytecode: true })).toContain('--no-bytecode');
    expect(plan({ aot: true, bytecode: false }, { bytecode: true }).options.bytecode).toBe(
      undefined,
    );
  });

  test('refuses cross-compiling, but takes this machine as a target', () => {
    const other = hostTarget() === 'bun-linux-x64' ? 'bun-windows-x64' : 'bun-linux-x64';

    expect(refused({ aot: true, target: other })).toContain(
      `--aot builds only for the machine it runs on (${hostTarget()}), not ${other}`,
    );
    expect(plan({ aot: true, target: hostTarget() }).options.compile).toMatchObject({
      target: hostTarget(),
      aot: true,
    });
  });

  test('the AOT-only options need --aot', () => {
    expect(refused({ compile: true, aotHarden: ['proof-checks'] })).toBe(
      '--aot-harden only applies with --aot.',
    );
    expect(refused({ explain: 'text', aotRecordOrder: true, aotOrder: ['a'] })).toBe(
      '--aot-order, --aot-record-order, --explain only applies with --aot.',
    );
    // Empty lists aren't options given.
    expect(plan({ aotHarden: [], aotOrder: [] }).options.compile).toBeUndefined();
  });

  test('--aot-harden takes only the names Bun knows', () => {
    const flags = { aot: true, aotHarden: ['proof-check'] } as unknown as BuildFlags;

    expect(refused(flags)).toBe(
      '--aot-harden takes proof-checks, bounds-checks, ignore-told-ranges (got "proof-check").',
    );
  });
});

describe('config fields', () => {
  test('aot, aotHarden, aotOrder, aotRecordOrder and trim are known and checked', () => {
    const build: BuildFlags = {
      aot: true,
      aotHarden: ['proof-checks'],
      aotOrder: ['profiles/startup.order'],
      aotRecordOrder: false,
      trim: true,
    };

    expect(validateConfig({ build }, 'bunavel.json').build).toEqual(build);
    let message = '';

    try {
      validateConfig(
        { build: { aot: 'yes', aotHarden: ['fast'], aotOrder: ['../x'], trim: 1 } },
        'bunavel.json',
      );
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('build.aot must be true or false (got "yes")');
    expect(message).toContain(
      "build.aotHarden must list only 'proof-checks', 'bounds-checks', 'ignore-told-ranges' (got [\"fast\"])",
    );
    expect(message).toContain('build.aotOrder must be a path inside the workspace');
    expect(message).toContain('build.trim must be true or false (got 1)');
  });
});

describe('--explain', () => {
  test('asks the build itself for the report (compile.aotExplain), not a second build', () => {
    const { options } = plan({ aot: true, explain: 'guards-json' });

    expect(options.compile as AotCompileOptions).toMatchObject({
      aot: true,
      aotExplain: 'guards-json',
    });
    // No report without asking for one.
    expect((plan({ aot: true }).options.compile as AotCompileOptions).aotExplain).toBeUndefined();
  });

  test("the report is the build's verbose messages; the rest stay logs", () => {
    const logs = [
      { level: 'verbose', message: '{"rank":1}' },
      { level: 'warning', message: 'a warning' },
      { level: 'verbose', message: '{"rank":2}' },
    ];

    expect(splitExplain(logs, 'json')).toEqual({
      report: ['{"rank":1}', '{"rank":2}'],
      logs: [{ level: 'warning', message: 'a warning' }],
    });
  });

  test("a text report takes the compiler's TS100058 notes; a JSON one leaves them as logs", () => {
    const ts = {
      level: 'warning',
      message: "TS100058: the pattern of this regular expression isn't a constant",
      position: { file: 'src/a.ts', line: 3, column: 7 },
    };

    expect(splitExplain([ts], 'text')).toEqual({
      report: [
        "note: TS100058: the pattern of this regular expression isn't a constant (src/a.ts:3:7)",
      ],
      logs: [],
    });
    expect(splitExplain([ts], 'guards-json')).toEqual({ report: [], logs: [ts] });
  });
});

test('a macro, which Bun refuses under --aot, gets a line that says what to do', () => {
  expect(aotFailureHint(['BuildMessage: TS100053: Macros are disabled'])).toContain(
    "--aot doesn't run macros",
  );
  expect(aotFailureHint(['error: something else'])).toBeUndefined();
});

describe('a Bun without the compiler', () => {
  test('is detected, and the error names it and the version to upgrade to', () => {
    const bun = join(root, 'no-such-bun');

    expect(bunSupportsAot(bun)).toBe(false);
    expect(() => requireAot('--aot', bun, {})).toThrow(
      `this one (${Bun.version}, ${bun}) doesn't: Bun ${AOT_MIN_BUN} or later has the compiler. ` +
        'Upgrade it with `bun upgrade`. Without --aot, --compile builds a JIT executable.',
    );
    expect(() => requireAot('--trim', bun, {})).toThrow('Without --trim, --compile builds');
  });

  test('started by another Bun with `bun x` (the shebang ran the PATH one): says to add --bun', () => {
    const bun = join(root, 'no-such-bun');
    // A stand-in canary, in a folder with a space: its `build --help` lists --aot.
    const canary = join(root, 'my canary', 'bun');

    mkdirSync(join(root, 'my canary'), { recursive: true });
    writeFileSync(canary, "#!/bin/sh\necho '  --aot  compile ahead of time'\n", { mode: 0o755 });
    const agent = 'bun/9.9.9 npm/? node/v24 darwin arm64';

    expect(launcherBun({ npm_config_user_agent: agent, _: canary })).toEqual({
      version: '9.9.9',
      path: canary,
    });
    expect(launcherBun({ npm_config_user_agent: `bun/${Bun.version} npm/?` })).toBeUndefined();

    for (const other of ['/usr/bin/env', '/usr/local/bin/bunx', '/x/bundle', '/x/bunavel'])
      expect(launcherBun({ npm_config_user_agent: agent, _: other })?.path).toBeUndefined();

    for (const ok of ['/x/bun', 'C:\\bun\\bun.exe', '/x/bun-canary'])
      expect(launcherBun({ npm_config_user_agent: agent, _: ok })?.path).toBe(ok);

    expect(() => requireAot('--aot', bun, { npm_config_user_agent: agent, _: canary })).toThrow(
      "You started bunavel with Bun 9.9.9, but the bin's shebang (#!/usr/bin/env -S bun ...) ran " +
        `the bun on your PATH. Add --bun so that Bun runs the CLI: '${canary}' x --bun bunavel build --aot.`,
    );
    // A launcher path without the compiler isn't named.
    const missing = { npm_config_user_agent: agent, _: join(root, 'bun-missing') };

    expect(() => requireAot('--aot', bun, missing)).toThrow(
      'Add --bun so that Bun runs the CLI: <that-bun> x --bun bunavel build --aot.',
    );
  });

  test.skipIf(bunSupportsAot())('bunavel build --aot refuses before building', async () => {
    const r = await runCli(['build', '--aot'], root);

    expect(r.code).toBe(1);
    expect(r.err).toContain(`--aot needs a Bun that compiles ahead of time`);
    const trim = await runCli(['build', '--compile', '--trim'], root);

    expect(trim.err).toContain('--trim needs a Bun that compiles ahead of time');
  });
});

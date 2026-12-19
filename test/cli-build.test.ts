// `bunavel build`: the Bun.build options it derives, externals for optional peers that aren't
// installed, and TC39 decorators + Symbol.metadata surviving minification.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  LoadedConfig,
  ResolvedProject,
} from '../packages/cli/src/interfaces/config.interface';
import { formatBuildLog } from '../packages/cli/src/utils/build-log';
import { buildPlan } from '../packages/cli/src/utils/build-plan';
import { REPO, runCli, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-cli-build-');

afterAll(cleanup);

function write(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const project = (root: string, name = 'demo'): ResolvedProject => ({
  name,
  type: 'app',
  root,
  sourceRoot: join(root, 'src'),
  entryPath: join(root, 'src', 'main.ts'),
  build: {},
});

describe('buildPlan', () => {
  const root = join(base, 'plan');

  write(root, { 'package.json': '{}', 'src/main.ts': '' });
  const loaded: LoadedConfig = { root, config: {} };
  const entry = join(root, 'src', 'main.ts');

  test('defaults: bun target, ESM, dist/, no minify', () => {
    const { options, output } = buildPlan(loaded, project(root), entry, {});

    expect(options).toMatchObject({
      target: 'bun',
      format: 'esm',
      outdir: join(root, 'dist'),
      minify: false,
      sourcemap: 'none',
    });
    expect(output).toBe(join(root, 'dist'));
    // A production build unless asked: Bun's default.
    expect(options.development).toBeUndefined();
  });

  test('--development (or build.development) builds for development; --no-development wins', () => {
    const dev = (build: ResolvedProject['build'], flags: Parameters<typeof buildPlan>[3]) =>
      buildPlan(loaded, { ...project(root), build }, entry, flags).options.development;

    expect(dev({}, { development: true })).toBe(true);
    expect(dev({ development: true }, {})).toBe(true);
    expect(dev({ development: true }, { development: false })).toBeUndefined();
  });

  test('an executable loads .env and bunfig.toml unless the config turns them off', () => {
    const plan = (build: ResolvedProject['build']) =>
      buildPlan(loaded, { ...project(root), build }, entry, { compile: true }).options.compile;

    expect(plan({})).toMatchObject({ autoloadDotenv: true, autoloadBunfig: true });
    expect(plan({ autoloadDotenv: false, autoloadBunfig: false })).toMatchObject({
      autoloadDotenv: false,
      autoloadBunfig: false,
    });
  });

  test('--minify keeps names; --compile writes an executable named after the project', () => {
    const { options, output } = buildPlan(loaded, project(root), entry, {
      minify: true,
      compile: true,
      bytecode: true,
      sourcemap: 'linked',
    });

    expect(options.minify).toEqual({
      whitespace: true,
      syntax: true,
      identifiers: true,
      keepNames: true,
    });
    expect(options.compile).toEqual({
      outfile: join(root, 'dist', 'demo'),
      autoloadDotenv: true,
      autoloadBunfig: true,
    });
    expect(options.bytecode).toBe(true);
    expect(options.outdir).toBeUndefined();
    expect(output).toBe(join(root, 'dist', 'demo'));
  });

  test('cross-compile targets, and the rules around them', () => {
    const { options } = buildPlan(loaded, project(root), entry, {
      compile: true,
      target: 'bun-windows-x64',
    });

    expect(options.compile).toEqual({
      target: 'bun-windows-x64',
      outfile: join(root, 'dist', 'demo.exe'),
      autoloadDotenv: true,
      autoloadBunfig: true,
    });
    expect(() => buildPlan(loaded, project(root), entry, { target: 'bun-linux-x64' })).toThrow(
      'add --compile',
    );
    expect(() => buildPlan(loaded, project(root), entry, { target: 'node' })).toThrow(
      '--target must be',
    );
    expect(() => buildPlan(loaded, project(root), entry, { bytecode: true })).toThrow(
      '--bytecode needs --compile',
    );
  });

  test('monorepo default outdir is dist/apps/<project>; config and flags merge, flags win', () => {
    const mono: LoadedConfig = { root, config: { projects: {} } };

    expect(buildPlan(mono, project(root, 'api'), entry, {}).output).toBe(
      join(root, 'dist', 'apps', 'api'),
    );
    const p = { ...project(root), build: { minify: true, outdir: 'out', external: ['pg-native'] } };
    const plan = buildPlan(loaded, p, entry, { outdir: 'other' });

    expect(plan.output).toBe(join(root, 'other'));
    expect(plan.options.minify).not.toBe(false);
    expect(plan.options.external).toContain('pg-native');
  });
});

describe('optional peers that are not installed', () => {
  // A bunavel-style package with an optional peer imported lazily, as @bunavel/mail does with
  // react-email. The peer isn't installed: bundling it as is would fail to resolve.
  const root = join(base, 'lazy');

  write(root, {
    'package.json': JSON.stringify({
      name: 'lazy-app',
      dependencies: { '@bunavel/fake-lazy': '*' },
    }),
    'node_modules/@bunavel/fake-lazy/package.json': JSON.stringify({
      name: '@bunavel/fake-lazy',
      version: '1.0.0',
      type: 'module',
      exports: { '.': './index.js' },
      peerDependencies: { 'definitely-missing-peer': '*' },
      peerDependenciesMeta: { 'definitely-missing-peer': { optional: true } },
    }),
    'node_modules/@bunavel/fake-lazy/index.js':
      "export const ready = 'ready';\nexport const load = () => import('definitely-missing-peer');\nexport const loadSub = () => import('definitely-missing-peer/sub');\n",
    'src/main.ts': [
      "import { load, loadSub, ready } from '@bunavel/fake-lazy';",
      'console.log(ready);',
      "await load().then(() => console.log('loaded'), (e) => console.log('lazy failed:', String(e.message).includes('definitely-missing-peer')));",
      "await loadSub().catch(() => console.log('sub failed'));",
    ].join('\n'),
  });

  test('are left external, so the bundle builds, boots, and fails only where it reaches them', async () => {
    const plan = buildPlan({ root, config: {} }, project(root), join(root, 'src', 'main.ts'), {});
    const without = await Bun.build({ ...plan.options, plugins: [], outdir: join(root, 'no-ext') });

    expect(without.success).toBe(false); // what bunavel build avoids
    const result = await Bun.build(plan.options);

    expect(result.success).toBe(true);
    expect([...plan.externalized].sort()).toEqual([
      'definitely-missing-peer',
      'definitely-missing-peer/sub',
    ]);
    // A dynamic import stays dynamic: nothing hoisted to a static import that would fail at boot.
    expect(await Bun.file(join(root, 'dist', 'main.js')).text()).not.toMatch(
      /import ?["']definitely-missing-peer/,
    );
    const run = Bun.spawnSync([process.execPath, join(root, 'dist', 'main.js')], { cwd: base });

    expect(run.stdout.toString()).toBe('ready\nlazy failed: true\nsub failed\n');
  });

  test("the app's own imports of a missing package still fail the build, static or dynamic", async () => {
    for (const line of [
      "import 'definitely-missing-peer';",
      "await import('definitely-missing-peer');",
    ]) {
      write(root, { 'src/own.ts': line });
      const plan = buildPlan({ root, config: {} }, project(root), join(root, 'src', 'own.ts'), {
        outdir: join(root, 'own-out'),
      });
      const result = await Bun.build(plan.options);

      expect(result.success).toBe(false);
      expect(result.logs.map(String).join('\n')).toContain('definitely-missing-peer');
      expect(plan.externalized.size).toBe(0);
    }
  });
});

describe('bunavel build: paths and assets', () => {
  const root = join(base, 'paths');

  write(root, {
    'package.json': '{"name":"paths"}',
    'bunavel.json': JSON.stringify({ build: { assets: ['public', 'views/*.txt'] } }),
    'src/main.ts': "console.log('hi');\n",
    'public/a.css': 'a',
    'public/img/b.svg': 'b',
    'views/page.txt': 'p',
    'views/skip.md': 's',
  });

  test('--outdir is relative to where you run it; absolute stays absolute', async () => {
    expect((await runCli(['build', '--outdir', 'out'], join(root, 'src'))).code).toBe(0);
    expect(existsSync(join(root, 'src', 'out', 'main.js'))).toBe(true);
    const abs = join(base, 'abs-out');

    expect((await runCli(['build', '--outdir', abs], root)).code).toBe(0);
    expect(existsSync(join(abs, 'main.js'))).toBe(true);
  });

  test('build.assets are copied next to the bundle', async () => {
    const r = await runCli(['build'], root);

    expect(r.out).toContain('copied 3 asset file(s) to dist');
    const copied = [...new Bun.Glob('**/*').scanSync({ cwd: join(root, 'dist') })].sort();

    expect(copied).toEqual(['main.js', 'public/a.css', 'public/img/b.svg', 'views/page.txt']);
  });

  test('a target Bun rejects, or a failing Bun.build, is a clean error', async () => {
    const bad = await runCli(['build', '--compile', '--target', 'bun-linux-x64-glibc-musl'], root);

    expect([bad.code, bad.err]).toEqual([1, expect.stringContaining('bun-darwin-arm64')]);
    write(root, { 'bad.json': JSON.stringify({ entryFile: 'nope.ts' }) });
    expect((await runCli(['build', '-c', 'bad.json'], root)).err).toContain('Entry file not found');
  });
});

describe('build errors', () => {
  test('name the file, line and column, with the line and a caret', async () => {
    const root = join(base, 'syntax');

    write(root, { 'package.json': '{}', 'src/main.ts': "console.log('ok');\n\tconst a = ;\n" });
    const r = await runCli(['build'], root);

    expect(r.code).toBe(1);
    expect(r.err).toContain(
      ['Unexpected ;', '  at src/main.ts:2:12', '  2 | \tconst a = ;', '    | \t          ^'].join(
        '\n',
      ),
    );
  });

  test('the caret stops at the end of the line; a long line is cut around the column', () => {
    const at = (lineText: string, column: number, length: number) =>
      formatBuildLog(
        { message: 'm', position: { file: '/x/a.ts', line: 1, column, lineText, length } },
        base,
      )
        .split('\n')
        .slice(2);

    expect(at('let a = b;', 9, 50)).toEqual(['  1 | let a = b;', '    |         ^^']);
    const long = `${'x'.repeat(300)}BAD${'y'.repeat(300)}`;
    const [source, caret] = at(long, 301, 3);

    expect(source!.length).toBeLessThan(140);
    expect(source).toStartWith('  1 | …x');
    expect(source).toEndWith('y…');
    expect(source!.indexOf('BAD')).toBe(caret!.indexOf('^^^'));
  });

  test('a message without a position, or outside the project, stays readable', () => {
    expect(formatBuildLog({ message: 'Bundle failed', position: null }, base)).toBe(
      'Bundle failed',
    );
    expect(
      formatBuildLog(
        { message: 'x', position: { file: '/elsewhere/a.ts', line: 1, column: 1 } },
        base,
      ),
    ).toBe('x\n  at /elsewhere/a.ts:1:1');
  });
});

describe('decorators and Symbol.metadata', () => {
  // Inside the repo so `bunavel` resolves to the workspace packages.
  const root = join(REPO, 'test', 'fixtures', 'cli-decorators');

  test.each([false, true])('survive bundling (minify: %p)', async (minify) => {
    const outdir = join(base, `decorators-${minify}`);
    const plan = buildPlan({ root, config: {} }, project(root), join(root, 'src', 'main.ts'), {
      minify,
      outdir,
    });

    plan.options.outdir = outdir;
    const result = await Bun.build(plan.options);

    expect(result.logs.map(String)).toEqual([]);
    expect(result.success).toBe(true);
    const run = Bun.spawnSync([process.execPath, join(outdir, 'main.js')], { cwd: base });

    expect(run.stderr.toString()).toBe('');
    expect(JSON.parse(run.stdout.toString())).toEqual({
      metadata: ['tagged'],
      className: 'TaggedService',
      routes: [['GET', '/things/:id']],
      response: { id: 7, by: 'TaggedService', guard: 'allowed' },
      invalid: 400,
    });
  });
});

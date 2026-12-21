// Shell completion: the `__complete` protocol (scripts and --install: cli-completion-scripts).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHELLS } from '../packages/cli/src/completion/shells';
import { BIN, runCli, tempDir } from './fixtures/cli-harness';

const { dir, cleanup } = tempDir('bunavel-complete-');

afterAll(cleanup);

/** Runs `__complete` in-process: the candidate values, their descriptions, and the directive. */
async function complete(words: string[], cwd = dir) {
  const r = await runCli(['__complete', ...words], cwd);

  expect(r.code).toBe(0);
  const lines = r.out.split('\n');
  const directive = Number(lines.pop()!.slice(1));
  const values = lines.filter(Boolean).map((l) => l.split('\t')[0]!);
  const descriptions = Object.fromEntries(lines.filter(Boolean).map((l) => l.split('\t')));

  return { values, descriptions, directive, raw: r.out };
}

const NO_FILES = 4;
const DIRS = 16;

describe('__complete', () => {
  let mono = '';

  beforeAll(() => {
    mono = join(dir, 'mono');
    mkdirSync(join(mono, 'apps', 'shop', 'src'), { recursive: true });
    writeFileSync(join(mono, 'package.json'), '{"name":"mono"}');
    writeFileSync(
      join(mono, 'bunavel.json'),
      JSON.stringify({
        monorepo: true,
        defaultProject: 'shop',
        projects: {
          shop: { type: 'app', root: 'apps/shop', sourceRoot: 'apps/shop/src' },
          admin: { type: 'application', root: 'apps/admin', sourceRoot: 'apps/admin/src' },
          shared: { type: 'library', root: 'libs/shared', sourceRoot: 'libs/shared/src' },
        },
      }),
    );
    writeFileSync(join(dir, 'package.json'), '{"name":"plain"}');
  });

  test('empty input lists the commands once, with descriptions, and never files', async () => {
    const r = await complete(['']);

    expect(r.values).toEqual([
      'new',
      'generate',
      'routes',
      'start',
      'build',
      'repl',
      'outbox',
      'info',
      'completion',
      'help',
    ]);
    expect(r.descriptions.build).toContain('Bundle an app');
    expect(r.directive).toBe(NO_FILES);
    expect(r.raw.endsWith('\n:4')).toBe(true);
    // No words at all is the same as one empty word.
    expect((await complete([])).values).toEqual(r.values);
  });

  test('a partial command completes names and aliases', async () => {
    expect((await complete(['ge'])).values).toEqual(['generate']);
    expect((await complete(['g'])).values).toEqual(['generate', 'g']);
    expect((await complete(['i'])).values).toEqual(['info', 'i']);
    expect((await complete(['__'])).values).toEqual([]);
    expect((await complete(['--v'])).values).toEqual(['--version']);
    expect((await complete(['help', 'b'])).values).toEqual(['build']);
  });

  test('after generate: schematic names, aliases once something is typed', async () => {
    const all = await complete(['generate', '']);

    expect(all.values).toContain('controller');
    expect(all.values).not.toContain('co');
    expect(all.directive).toBe(NO_FILES);
    expect((await complete(['g', 's'])).values).toEqual(['service', 's', 'scheduled']);
    expect((await complete(['g', 'res'])).descriptions.resource).toContain('CRUD');
    // The name after the schematic is free text.
    expect(await complete(['g', 'service', ''])).toMatchObject({ values: [], directive: NO_FILES });
  });

  test('options of the current command', async () => {
    const r = await complete(['build', '--']);

    expect(r.values).toEqual([
      '--compile',
      '--minify',
      '--sourcemap',
      '--target',
      '--outdir',
      '--bytecode',
      '--no-bytecode',
      '--development',
      '--no-development',
      '--aot',
      '--no-aot',
      '--aot-harden',
      '--aot-order',
      '--aot-record-order',
      '--explain',
      '--trim',
      '--no-trim',
      '--all',
      '--config',
      '--help',
    ]);
    expect(r.descriptions['--compile']).toBe('Produce a single executable (Bun runtime included)');
    expect((await complete(['g', 'x', 'y', '--n'])).values).toEqual(['--no-flat', '--no-spec']);
    // Hidden options are never offered.
    expect((await complete(['g', '--pre'])).values).toEqual([]);
  });

  test('after a flag expecting a value: its choices, or the right kind of value', async () => {
    expect((await complete(['build', '--sourcemap', ''])).values).toEqual([
      'none',
      'linked',
      'external',
      'inline',
    ]);
    expect((await complete(['build', '--sourcemap=ex'])).values).toEqual(['--sourcemap=external']);
    expect((await complete(['new', 'x', '-p', 'p'])).values).toEqual(['pnpm']);
    expect((await complete(['new', 'x', '--package-manager', ''])).values).toHaveLength(4);
    expect((await complete(['build', '--target', 'bun-linux-x64'])).values).toEqual([
      'bun-linux-x64',
      'bun-linux-x64-musl',
    ]);
    // Paths fall back to the shell: files, or folders only.
    expect((await complete(['start', '--env-file', ''])).directive).toBe(0);
    expect((await complete(['build', '--outdir', ''])).directive).toBe(DIRS);
    expect((await complete(['start', '-c', ''])).directive).toBe(0);
    // A free-form value: nothing to offer, and no files either.
    expect(await complete(['start', '--port', ''])).toMatchObject({
      values: [],
      directive: NO_FILES,
    });
    expect((await complete(['completion', ''])).values).toEqual([...SHELLS]);
  });

  test('options already used are left out, unless repeatable', async () => {
    const r = await complete(['start', '-w', '--port', '3000', '--env-file', 'a', '--']);

    expect(r.values).not.toContain('--watch');
    expect(r.values).not.toContain('--port');
    expect(r.values).toContain('--env-file');
    expect(r.values).toContain('--hot');
    // Combined short flags and the --no- form count too.
    const combined = await complete(['start', '-wd', '--no-clear-screen', '--']);

    expect(combined.values).not.toContain('--debug');
    expect(combined.values).not.toContain('--clear-screen');
    expect(combined.values).not.toContain('--no-clear-screen');
    expect((await complete(['build', '--help', '--h'])).values).toEqual([]);
  });

  test('after -- the words belong to the app: fall back to files', async () => {
    expect(await complete(['start', '--', ''])).toMatchObject({ values: [], directive: 0 });
    expect(await complete(['start', '--', '--w'])).toMatchObject({ values: [], directive: 0 });
  });

  test('monorepo project names, read from the config like the commands do', async () => {
    expect((await complete(['start', ''], mono)).values).toEqual(['shop', 'admin']);
    expect((await complete(['build', 'a'], mono)).values).toEqual(['admin']);
    expect((await complete(['g', 'service', 'x', '--project', ''], mono)).values).toEqual([
      'shop',
      'admin',
      'shared',
    ]);
    expect((await complete(['g', 's', 'x', '-p', 'sh'], mono)).descriptions).toEqual({
      shop: 'app in apps/shop',
      shared: 'library in libs/shared',
    });
    // From a subfolder, and through --config from elsewhere.
    expect((await complete(['start', ''], join(mono, 'apps', 'shop'))).values).toEqual([
      'shop',
      'admin',
    ]);
    expect((await complete(['start', '-c', 'mono/bunavel.json', ''], dir)).values).toEqual([
      'shop',
      'admin',
    ]);
    // A standard project, or a broken config: no names, and no error output.
    expect((await complete(['start', ''])).values).toEqual([]);
    writeFileSync(join(dir, 'broken.json'), '{');
    const broken = await runCli(['__complete', 'start', '-c', 'broken.json', ''], dir);

    expect([broken.out, broken.err]).toEqual([':4', '']);
  });

  test('a config that prints, hangs or loads slowly never reaches the shell', () => {
    // A config is plain code: it may log, keep a handle open, or take its time.
    const project = (name: string, body: string) => {
      const root = join(dir, name);

      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'package.json'), `{"name":"${name}"}`);
      writeFileSync(join(root, 'bunavel.config.js'), body);

      return root;
    };

    const projects = `{ projects: { api: { type: 'app', root: 'api', sourceRoot: 'api/src' } } }`;

    const tab = (cwd: string) => {
      const started = performance.now();
      const proc = Bun.spawnSync([process.execPath, BIN, '__complete', 'start', ''], {
        cwd,
        timeout: 10_000,
      });

      return { out: proc.stdout.toString(), ms: performance.now() - started, code: proc.exitCode };
    };

    const noisy = tab(
      project(
        'noisy',
        `console.log('hello'); process.stdout.write('raw\\n'); console.error('oops');\n` +
          `setInterval(() => {}, 1000);\nexport default ${projects};\n`,
      ),
    );

    expect(noisy).toMatchObject({ out: 'api\tapp in api\n:4\n', code: 0 });
    // An open handle (setInterval) doesn't keep the shell waiting.
    expect(noisy.ms).toBeLessThan(2000);
    const slow = tab(project('slow', `await Bun.sleep(5000);\nexport default ${projects};\n`));

    expect(slow).toMatchObject({ out: ':1\n', code: 0 });
    expect(slow.ms).toBeLessThan(3000);
  }, 20_000);

  test('a long candidate list reaches a slow pipe whole', () => {
    // Well over a pipe's 64 KiB, read only after a pause: exiting early would cut it short.
    const root = join(dir, 'many');

    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'package.json'), '{"name":"many"}');
    const names = Array.from({ length: 5000 }, (_, i) => `project-number-${i}`);
    const projects = names.map((n) => [n, { type: 'app', root: n, sourceRoot: `${n}/src` }]);

    writeFileSync(
      join(root, 'bunavel.json'),
      JSON.stringify({ projects: Object.fromEntries(projects) }),
    );
    const proc = Bun.spawnSync(
      ['sh', '-c', `"$0" "$1" __complete start '' | { sleep 0.5; cat; }`, process.execPath, BIN],
      { cwd: root, timeout: 15_000 },
    );
    const lines = proc.stdout.toString().split('\n');

    expect(lines.pop()).toBe('');
    expect(lines.pop()).toBe(':4');
    expect(lines.map((l) => l.split('\t')[0])).toEqual(names);
    // A reader that stops early (`| head -1`) gets no error output.
    const head = Bun.spawnSync(
      ['sh', '-c', `"$0" "$1" __complete start '' | head -1`, process.execPath, BIN],
      { cwd: root, timeout: 15_000 },
    );

    expect(head.stdout.toString()).toBe('project-number-0\tapp in project-number-0\n');
    expect(head.stderr.toString()).toBe('');
  }, 20_000);

  test('values and descriptions are kept to one line without tabs', async () => {
    const { formatCompletion } = await import('../packages/cli/src/completion/completion.protocol');

    expect(
      formatCompletion({
        candidates: [
          { value: 'a\tb', description: 'one\ntwo' },
          { value: 'c\nd' },
          { value: '\t' },
        ],
        directive: 4,
      }),
    ).toBe('a b\tone\nc d\n:4');
  });

  test('unknown or hidden commands complete nothing', async () => {
    expect(await complete(['deploy', ''])).toMatchObject({ values: [], directive: NO_FILES });
    expect(await complete(['__complete', ''])).toMatchObject({ values: [], directive: NO_FILES });
  });

  test('is fast through the bin (lazy command modules)', () => {
    const times: number[] = [];

    for (let i = 0; i < 5; i++) {
      const started = performance.now();
      const proc = Bun.spawnSync([process.execPath, BIN, '__complete', 'g', 's'], { cwd: dir });

      times.push(performance.now() - started);
      expect(proc.stdout.toString()).toContain('service');
    }

    // Generous for a loaded CI machine; typically ~25 ms (see the README).
    expect(Math.min(...times)).toBeLessThan(300);
  });
});

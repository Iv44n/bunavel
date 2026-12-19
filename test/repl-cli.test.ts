// `bunavel repl`: which file it opens (replTarget), then the real bin in a fresh process with
// input piped in, on test/fixtures/cli-repl: its repl.ts by default, a module file when named.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedProject } from '../packages/cli/src/interfaces/config.interface';
import { findRootModule } from '../packages/cli/src/utils/find-root-module';
import { replTarget } from '../packages/cli/src/utils/repl-target';
import { Module } from 'bunavel';
import { BIN, runCli, tempDir } from './fixtures/cli-harness';

const FIXTURE = join(import.meta.dir, 'fixtures', 'cli-repl');
const { dir, cleanup } = tempDir('bunavel-repl-cli-');

afterAll(cleanup);

const project = (root: string, type: 'app' | 'library' = 'app'): ResolvedProject => ({
  name: 'shop',
  type,
  root,
  sourceRoot: join(root, 'src'),
  entryPath: type === 'app' ? join(root, 'src', 'main.ts') : undefined,
  build: {},
});

/** Runs the bin with `input` on stdin; resolves with its exit code and output. */
async function bunavel(args: string[], input: string) {
  const proc = Bun.spawn([process.execPath, BIN, 'repl', ...args], {
    cwd: FIXTURE,
    stdin: new TextEncoder().encode(input),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { code, out, err };
}

describe('replTarget', () => {
  test('repl.ts next to the entry comes first, run as a script', () => {
    expect(replTarget(project(FIXTURE), FIXTURE)).toEqual({
      file: join(FIXTURE, 'src', 'repl.ts'),
      script: true,
    });
  });

  test('else app.module.ts, opened by the runner', () => {
    const root = join(dir, 'module-only');

    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'app.module.ts'), '');
    expect(replTarget(project(root), root)).toEqual({
      file: join(root, 'src', 'app.module.ts'),
      script: false,
    });
  });

  test('a file given is used as it is: a repl.ts runs as a script, others are module files', () => {
    expect(replTarget(project(FIXTURE), FIXTURE, 'src/app.module.ts').script).toBe(false);
    expect(replTarget(project(FIXTURE), join(FIXTURE, 'src'), 'repl.ts').script).toBe(true);
    expect(() => replTarget(project(FIXTURE), FIXTURE, 'src/missing.ts')).toThrow(
      'File not found: src/missing.ts',
    );
  });

  test('nothing to open, or a library, is a clear error', () => {
    const root = join(dir, 'empty');

    mkdirSync(join(root, 'src'), { recursive: true });
    expect(() => replTarget(project(root), root)).toThrow('No repl or app.module file in src');
    expect(() => replTarget(project(root, 'library'), root)).toThrow('is a library');
  });
});

describe('findRootModule', () => {
  @Module({})
  class AppModule {}

  @Module({})
  class OtherModule {}

  test('AppModule, else the default export, else the only module', () => {
    expect(findRootModule({ OtherModule, AppModule }, 'f.ts')).toBe(AppModule);
    expect(findRootModule({ OtherModule, default: AppModule }, 'f.ts')).toBe(AppModule);
    expect(findRootModule({ OtherModule, value: 1 }, 'f.ts')).toBe(OtherModule);
  });

  test('none, or several without a name, is an error naming them', () => {
    expect(() => findRootModule({ value: 1 }, 'f.ts')).toThrow('f.ts exports no @Module() class');
    expect(() => findRootModule({ A: AppModule, B: OtherModule }, 'f.ts')).toThrow(
      'exports several modules (A, B)',
    );
  });
});

describe('bunavel repl', () => {
  test('help lists it with its entry argument', async () => {
    const r = await runCli(['repl', '--help'], FIXTURE, { columns: 200 });

    expect(r.code).toBe(0);
    expect(r.out).toContain('Usage: bunavel repl [entry] [options]');
    expect(r.out).toContain('.bunavel_repl_history');
  });

  test('runs repl.ts by default; .exit closes the app with its shutdown hooks', async () => {
    const r = await bunavel([], 'get(UsersService).hello("CLI")\n.exit\n');

    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toContain('from repl.ts');
    expect(r.out).toContain('"Hello, CLI"');
    expect(r.out).toContain('onApplicationShutdown ran (close)');
  });

  test('a module file is opened by the runner; top-level await works', async () => {
    const r = await bunavel(
      ['src/app.module.ts'],
      'const all = await app.get((await import("./src/app.module.ts")).UsersService).findAll()\nall[0].name\n',
    );

    expect(r.code).toBe(0);
    expect(r.out).not.toContain('from repl.ts');
    expect(r.out).toContain('AppModule is running');
    expect(r.out).toContain('"Ada"');
    // The end of input closes the app too.
    expect(r.out).toContain('onApplicationShutdown ran (close)');
  });

  test('a file without a module fails with a message, not a stack', async () => {
    const r = await bunavel(['src/no-module.ts'], '');

    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      `bunavel repl: ${join(FIXTURE, 'src', 'no-module.ts')} exports no @Module() class: export the root module (AppModule, or a default export)`,
    );
  });
});

// `generate app` and `generate library`: monorepo conversion, workspace libraries,
// --project, and configs that can't be rewritten safely.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-cli-monorepo-');

afterAll(cleanup);

let app = '';
let n = 0;

beforeEach(async () => {
  const name = `app${n++}`;
  const r = await runCli(['new', name, '--skip-install', '--skip-git'], base);

  expect(r.code).toBe(0);
  app = join(base, name);
});

const read = (path: string) => Bun.file(join(app, path)).text();
const files = (dir: string) =>
  [...new Bun.Glob('**/*').scanSync({ cwd: join(app, dir), dot: true })].sort();
const g = (...args: string[]) => runCli(['generate', ...args], app);

describe('monorepo', () => {
  test('generate app converts a standard project into a monorepo', async () => {
    const r = await g('app', 'admin');

    expect(r.code).toBe(0);
    const own = `app${n - 1}`;

    expect(readdirSync(join(app, 'apps')).sort()).toEqual(['admin', own].sort());
    expect(files(`apps/${own}`)).toEqual([
      'src/app.controller.spec.ts',
      'src/app.controller.ts',
      'src/app.module.ts',
      'src/app.service.ts',
      'src/main.ts',
      'test/app.e2e.spec.ts',
      'tsconfig.app.json',
    ]);
    expect(existsSync(join(app, 'src'))).toBe(false);
    expect(existsSync(join(app, 'apps/admin/src/main.ts'))).toBe(true);
    const config = await read('bunavel.config.ts');

    expect(config).toContain(`defaultProject: '${own}',`);
    expect(config).toContain(
      "    admin: {\n      type: 'app',\n      root: 'apps/admin',\n      sourceRoot: 'apps/admin/src',\n      entryFile: 'main',\n    },",
    );
    expect(config).not.toContain("sourceRoot: 'src'");
    expect(JSON.parse(await read('tsconfig.json')).include).toEqual(['apps', 'libs']);
    expect(r.out).toContain(`MOVE   src → apps/${own}/src`);

    // generate --project targets an app; without it, the default one.
    await g('service', 'audit', '-p', 'admin');
    expect(await read('apps/admin/src/app.module.ts')).toContain(
      'providers: [AppService, AuditService],',
    );
    await g('service', 'billing');
    expect(await read(`apps/${own}/src/app.module.ts`)).toContain(
      'providers: [AppService, BillingService],',
    );
  });

  test('generate library: a workspace package with tsconfig paths', async () => {
    const r = await g('library', 'shared');

    expect(r.code).toBe(0);
    expect(files('libs/shared')).toEqual([
      'package.json',
      'src/index.ts',
      'src/shared.module.ts',
      'src/shared.service.spec.ts',
      'src/shared.service.ts',
      'tsconfig.lib.json',
    ]);
    expect(JSON.parse(await read('libs/shared/package.json'))).toMatchObject({
      name: '@app/shared',
      exports: { '.': './src/index.ts' },
    });
    const pkg = JSON.parse(await read('package.json'));

    expect(pkg.workspaces).toEqual(['libs/*']);
    expect(pkg.dependencies['@app/shared']).toBe('workspace:*');
    expect(JSON.parse(await read('tsconfig.json')).compilerOptions.paths).toEqual({
      '@app/shared': ['./libs/shared/src/index.ts'],
      '@app/shared/*': ['./libs/shared/src/*'],
    });
    expect(await read('bunavel.config.ts')).toContain("shared: {\n      type: 'library',");
    await g('lib', 'billing', '--scope', 'acme');
    expect(JSON.parse(await read('libs/billing/package.json')).name).toBe('@acme/billing');
    expect(await read('bunavel.config.ts')).toContain("libraryScope: '@acme',");
    expect((await g('lib', 'shared')).err).toContain('A project named "shared" already exists.');
  });

  test('a computed config is never half-converted', async () => {
    writeFileSync(
      join(app, 'bunavel.config.ts'),
      "export default { sourceRoot: process.env.SRC ?? 'src' };\n",
    );
    const r = await g('app', 'admin');

    expect(r.code).toBe(1);
    expect(r.err).toContain("Can't update bunavel.config.ts automatically");
    expect(existsSync(join(app, 'apps'))).toBe(false);
    expect(existsSync(join(app, 'src/main.ts'))).toBe(true);
  });

  test('conversion moves tsconfig paths along, names stale scripts, warns about comments', async () => {
    writeFileSync(
      join(app, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
            '@test/*': ['test/helpers/*'],
            '@lib': ['./vendor/lib.ts'],
          },
        },
        include: ['src', 'test'],
      }).replace('{', '{\n  // my comment\n'),
    );
    const pkg = JSON.parse(await read('package.json'));

    pkg.scripts.seed = 'bun src/seed.ts';
    pkg.scripts.lint = 'oxlint .';
    writeFileSync(join(app, 'package.json'), JSON.stringify(pkg));
    const r = await g('app', 'admin');

    expect(r.code).toBe(0);
    const own = `app${n - 1}`;

    expect(JSON.parse(await read('tsconfig.json')).compilerOptions.paths).toEqual({
      '@/*': [`./apps/${own}/src/*`],
      '@test/*': [`./apps/${own}/test/helpers/*`],
      '@lib': ['./vendor/lib.ts'],
    });
    expect(r.out).toContain(
      `These package.json scripts still mention src/ or test/, now under apps/${own}/: seed.`,
    );
    expect(r.err).toContain('tsconfig.json has comments; rewriting it drops them.');
  });
});

// `bunavel routes` and bunavel/client/generate: the map for test/fixtures/client-app, which
// test/client.test.ts types its calls with. The first test fails when that map is stale.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Bunavel, Controller, Get, Module, Version } from 'bunavel';
import { routeTypes, writeRouteTypes } from 'bunavel/client/generate';
import type { ResolvedProject } from '../packages/cli/src/interfaces/config.interface';
import { moduleTarget } from '../packages/cli/src/utils/module-target';
import { AppModule } from './fixtures/client-app/src/app.module';
import { BIN, tempDir } from './fixtures/cli-harness';

const FIXTURE = join(import.meta.dir, 'fixtures', 'client-app');
const SRC = join(FIXTURE, 'src');
const MAP = join(SRC, 'api.routes.ts');
const { dir, cleanup } = tempDir('bunavel-routes-');

afterAll(cleanup);

const app = await Bunavel.create(AppModule);

async function bunavel(args: string[]) {
  const proc = Bun.spawn([process.execPath, BIN, 'routes', ...args], {
    cwd: FIXTURE,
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

describe('routeTypes', () => {
  test('the fixture map is current (rerun `bunavel routes` in test/fixtures/client-app)', async () => {
    const result = await routeTypes(app, { outFile: MAP });

    expect(result.skipped).toEqual([]);
    expect(result.source).toBe(readFileSync(MAP, 'utf8'));
    expect(result.changed).toBe(false);
  });

  test('controller routes only: no SSE; multipart flagged; same-named classes aliased', async () => {
    const { source } = await routeTypes(app, { outFile: MAP });

    expect(source).not.toContain('/misc/ticks');
    expect(source).toContain("'POST /misc/avatar': Route<MiscController, 'avatar', true>;");
    expect(source).toContain(
      "import type { UsersController as UsersController2 } from './admin/users.controller';",
    );
    expect(source).toContain("'GET /admin/users': Route<UsersController2, 'list'>;");
    expect(source).toContain("'GET /users': Route<UsersController, 'list'>;");
  });

  test('imports are relative to the out file; clientImport is used as given', async () => {
    const outFile = join(dir, 'web', 'api.routes.ts');
    const result = await writeRouteTypes(app, { outFile, srcDir: SRC, clientImport: '@x/client' });

    expect(result.changed).toBe(true);

    const written = readFileSync(outFile, 'utf8');

    expect(written).toContain("import type { Route } from '@x/client';");
    expect(written).toMatch(/from '(\.\.\/)+.*test\/fixtures\/client-app\/src\/misc\.controller';/);
    expect((await writeRouteTypes(app, { outFile, srcDir: SRC })).changed).toBe(true);
    expect((await writeRouteTypes(app, { outFile, srcDir: SRC })).changed).toBe(false);
  });

  test('default exports are imported by default; commented-out classes and test files never load', async () => {
    const { source, skipped } = await routeTypes(app, { outFile: MAP });

    // legacy/old.ts and legacy/misc.e2e-spec.ts throw when imported.
    expect(skipped).toEqual([]);
    expect(source).toContain(
      "import type DefaultExportController from './default-export.controller';",
    );
  });

  test('a map that differs only in formatting or line endings is not stale', async () => {
    const outFile = join(dir, 'formatted.ts');
    const { source } = await routeTypes(app, { outFile, srcDir: SRC });

    writeFileSync(outFile, source.replaceAll("'", '"').replaceAll('\n', '\r\n'));
    expect((await routeTypes(app, { outFile, srcDir: SRC })).changed).toBe(false);
  });

  test('a second version of a route (header versioning) is skipped, with the reason', async () => {
    @Controller('cats')
    class CatsController {
      @Version('1')
      @Get('/')
      v1() {
        return 1;
      }

      @Version('2')
      @Get('/')
      v2() {
        return 2;
      }
    }

    @Module({ controllers: [CatsController] })
    class CatsModule {}

    const cats = await Bunavel.create(CatsModule);

    cats.enableVersioning({ type: 'header', header: 'x-version' });

    const { skipped } = await routeTypes(cats, { outFile: join(dir, 'cats.ts'), srcDir: SRC });

    expect(skipped[0]).toBe(
      'GET /cats (CatsController.v2): CatsController.v1 already answers it (a version picked by header or media type)',
    );
  });

  test('a module with no controllers imports nothing', async () => {
    @Module({})
    class Empty {}

    const result = await routeTypes(await Bunavel.create(Empty), {
      outFile: join(dir, 'empty.ts'),
      srcDir: SRC,
    });

    expect(result.skipped).toEqual([]);
    expect(result.source).toContain('export type ApiRoutes = {\n};');
  });

  test('a controller no file under srcDir exports is skipped, with the reason', async () => {
    @Controller('hidden')
    class Hidden {
      @Get('/')
      get() {
        return 1;
      }
    }

    @Module({ controllers: [Hidden] })
    class HiddenModule {}

    const result = await routeTypes(await Bunavel.create(HiddenModule), {
      outFile: join(dir, 'hidden.ts'),
      srcDir: SRC,
    });

    expect(result.skipped).toEqual([`GET /hidden: Hidden is not exported from a file in ${SRC}`]);
    expect(result.source).toContain('export type ApiRoutes = {\n};');
  });
});

describe('moduleTarget', () => {
  const project = (root: string, type: 'app' | 'library' = 'app'): ResolvedProject => ({
    name: 'shop',
    type,
    root,
    sourceRoot: join(root, 'src'),
    entryPath: type === 'app' ? join(root, 'src', 'main.ts') : undefined,
    build: {},
  });

  test('app.module next to the entry, else the file given; clear errors otherwise', () => {
    expect(moduleTarget(project(FIXTURE), FIXTURE)).toBe(join(SRC, 'app.module.ts'));
    expect(moduleTarget(project(FIXTURE), SRC, 'misc.controller.ts')).toBe(
      join(SRC, 'misc.controller.ts'),
    );
    expect(() => moduleTarget(project(FIXTURE), FIXTURE, 'src/nope.ts')).toThrow(
      'File not found: src/nope.ts',
    );
    expect(() => moduleTarget(project(FIXTURE, 'library'), FIXTURE)).toThrow('is a library');

    const empty = join(dir, 'empty');

    mkdirSync(join(empty, 'src'), { recursive: true });
    expect(() => moduleTarget(project(empty), empty)).toThrow('No app.module file in src');
  });
});

describe('bunavel routes', () => {
  test('--check passes on the current map and writes nothing', async () => {
    const r = await bunavel(['--check']);

    expect(r.code).toBe(0);
    expect(r.out).toContain('src/api.routes.ts is up to date (20 routes)');
  });

  test('writes the map to --out; --check exits 1 once it is stale', async () => {
    const out = join(dir, 'cli', 'api.routes.ts');
    const written = await bunavel(['-o', out]);

    expect(written.code).toBe(0);
    expect(written.out).toContain('(20 routes)');
    expect(readFileSync(out, 'utf8')).toContain(
      "'GET /users/:id': Route<UsersController, 'findOne'>;",
    );

    writeFileSync(out, '// stale\n');

    const stale = await bunavel(['--check', '-o', out]);

    expect(stale.code).toBe(1);
    expect(stale.err).toContain('is out of date: run bunavel routes');
    expect(readFileSync(out, 'utf8')).toBe('// stale\n');
  });

  test('an app that needs versioning points at the script', async () => {
    const r = await bunavel(['src/versioned.module.ts', '--check']);

    expect(r.code).toBe(1);
    expect(r.err).toContain('declares a version, but versioning is off');
    expect(r.err).toContain('writeRouteTypes()');
  });

  test('a file that exports no module fails clearly', async () => {
    const r = await bunavel(['src/users/users.dto.ts', '--check']);

    expect(r.code).toBe(1);
    expect(r.err).toContain('exports no @Module() class');
  });
});

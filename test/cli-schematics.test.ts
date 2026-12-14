// `bunavel new` and `bunavel generate`: the files each schematic writes, module registration
// and flags (--flat, --no-spec, --path, --dry-run, --skip-import). Monorepo mode: cli-monorepo.test.ts.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, runCli, tempDir } from './fixtures/cli-harness';

const { dir: base, cleanup } = tempDir('bunavel-cli-schematics-');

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

describe('new', () => {
  test('scaffolds a standard-mode app', async () => {
    expect(files('.')).toEqual([
      '.gitignore',
      'README.md',
      'bunavel.config.ts',
      'package.json',
      'src/app.controller.spec.ts',
      'src/app.controller.ts',
      'src/app.module.ts',
      'src/app.service.ts',
      'src/main.ts',
      'test/app.e2e.spec.ts',
      'tsconfig.json',
    ]);
    const pkg = JSON.parse(await read('package.json'));
    // bunavel at the framework's own version; zod and @types/bun at caret ranges; no typescript
    // (bun check needs none).
    const framework = (await Bun.file(join(REPO, 'packages/bunavel/package.json')).json()).version;

    expect(pkg.dependencies).toEqual({ bunavel: `^${framework}`, zod: '^4.6.7' });
    expect(pkg.devDependencies).toEqual({ '@types/bun': '^1.4.5' });
    expect(pkg.scripts).toMatchObject({
      'start:dev': 'bunavel start --watch',
      build: 'bunavel build',
      typecheck: 'bun check',
    });
    const tsconfig = JSON.parse(await read('tsconfig.json'));

    expect(tsconfig.compilerOptions.experimentalDecorators).toBeUndefined();
    expect(tsconfig.compilerOptions.lib).toEqual(['ESNext', 'esnext.decorators']);
    expect(await read('bunavel.config.ts')).toContain(
      "defineConfig({\n  sourceRoot: 'src',\n  entryFile: 'main',\n})",
    );
    expect(await read('src/main.ts')).toContain('await Bunavel.create(AppModule)');
  });

  test('refuses a non-empty folder; --dry-run writes nothing', async () => {
    expect((await runCli(['new', 'app0', '--skip-install', '--skip-git'], base)).err).toContain(
      "already exists and isn't empty",
    );
    const r = await runCli(['new', 'ghost', '--dry-run', '-p', 'npm'], base);

    expect(r.out).toContain('CREATE ghost/package.json');
    expect(existsSync(join(base, 'ghost'))).toBe(false);
    expect((await runCli(['new', 'x', '-p', 'deno'], base)).err).toContain(
      '--package-manager must be one of bun, npm, pnpm, yarn',
    );
  });
});

describe('generate', () => {
  test('controller: file, spec, registered in app.module', async () => {
    const r = await g('controller', 'cats');

    expect(r.code).toBe(0);
    expect(files('src/cats')).toEqual(['cats.controller.spec.ts', 'cats.controller.ts']);
    expect(await read('src/cats/cats.controller.ts')).toContain(
      "@Controller('/cats')\nexport class CatsController",
    );
    const module = await read('src/app.module.ts');

    expect(module).toContain("import { CatsController } from './cats/cats.controller';");
    expect(module).toContain('controllers: [AppController, CatsController],');
    expect(r.out).toContain('UPDATE src/app.module.ts');
  });

  test('module then service: the service lands in the new module', async () => {
    await g('module', 'users');
    expect(await read('src/app.module.ts')).toContain('imports: [UsersModule],');
    await g('service', 'users');
    const users = await read('src/users/users.module.ts');

    expect(users).toContain('@Module({ providers: [UsersService] })');
    expect(users).toContain("import { UsersService } from './users.service';");
    expect(await read('src/users/users.service.spec.ts')).toContain(
      'Test.createTestingModule({ providers: [UsersService] })',
    );
  });

  test('aliases, nested names, --flat, --no-spec, --path', async () => {
    await g('s', 'admin/audit-log', '--flat', '--no-spec');
    expect(files('src/admin')).toEqual(['audit-log.service.ts']);
    expect(await read('src/admin/audit-log.service.ts')).toContain(
      'export class AuditLogService {}',
    );
    expect(await read('src/app.module.ts')).toContain(
      "import { AuditLogService } from './admin/audit-log.service';",
    );
    await g('co', 'reports', '--path', 'features');
    expect(existsSync(join(app, 'src/features/reports/reports.controller.ts'))).toBe(true);
  });

  test('--dry-run prints the tree and a diff, writes nothing', async () => {
    const before = await read('src/app.module.ts');
    const r = await g('resource', 'cats', '--dry-run');

    expect(r.out).toContain('CREATE src/cats/cats.module.ts');
    expect(r.out).toContain('UPDATE src/app.module.ts');
    expect(r.out).toContain("+import { CatsModule } from './cats/cats.module';");
    expect(r.out).toContain('+  imports: [CatsModule],');
    expect(r.out).toContain('Dry run: nothing was written.');
    expect(existsSync(join(app, 'src/cats'))).toBe(false);
    expect(await read('src/app.module.ts')).toBe(before);
  });

  test('--skip-import leaves modules alone; unsafe modules get printed instructions', async () => {
    const before = await read('src/app.module.ts');

    await g('controller', 'quiet', '--skip-import');
    expect(await read('src/app.module.ts')).toBe(before);
    writeFileSync(
      join(app, 'src/app.module.ts'),
      "import { Module } from 'bunavel';\nconst providers = [];\n@Module({ providers })\nexport class AppModule {}\n",
    );
    const r = await g('service', 'loud');

    expect(r.code).toBe(0);
    expect(r.out).toContain("Not registered: couldn't edit src/app.module.ts safely");
    expect(r.out).toContain("import { LoudService } from './loud/loud.service';");
    expect(r.out).toContain('@Module({ providers: [LoudService] })');
  });

  test('ambiguous modules are not guessed', async () => {
    writeFileSync(
      join(app, 'src/other.module.ts'),
      "import { Module } from 'bunavel';\n@Module({})\nexport class OtherModule {}\n",
    );
    rmSync(join(app, 'src/app.module.ts'));
    // One module in the folder: that's the one.
    expect((await g('service', 'x', '--flat')).out).toContain('UPDATE src/other.module.ts');
    writeFileSync(
      join(app, 'src/second.module.ts'),
      "import { Module } from 'bunavel';\n@Module({})\nexport class SecondModule {}\n",
    );
    expect((await g('service', 'y', '--flat')).out).toContain(
      'several modules next to it (src/other.module.ts, src/second.module.ts)',
    );
  });

  test('resource: CRUD module, zod DTOs, entity, specs', async () => {
    await g('resource', 'categories');
    expect(files('src/categories')).toEqual([
      'categories.controller.spec.ts',
      'categories.controller.ts',
      'categories.module.ts',
      'categories.service.spec.ts',
      'categories.service.ts',
      'dto/create-category.dto.ts',
      'dto/update-category.dto.ts',
      'entities/category.entity.ts',
    ]);
    const controller = await read('src/categories/categories.controller.ts');

    expect(controller).toContain("@Post('/', { body: CreateCategoryDto })");
    expect(controller).toContain("create(ctx: Ctx<'/', { body: typeof CreateCategoryDto }>)");
    expect(controller).toContain("@Patch('/:id', { params: IdParams, body: UpdateCategoryDto })");
    expect(await read('src/categories/dto/create-category.dto.ts')).toContain(
      'export const CreateCategoryDto = z.object({',
    );
    expect(await read('src/categories/dto/update-category.dto.ts')).toContain(
      'CreateCategoryDto.partial()',
    );
    expect(await read('src/app.module.ts')).toContain('imports: [CategoriesModule],');
  });

  test('every other schematic writes what it should', async () => {
    const cases: [string, string, string[], string][] = [
      [
        'guard',
        'roles',
        ['roles/roles.guard.ts', 'roles/roles.guard.spec.ts'],
        'export class RolesGuard implements CanActivate',
      ],
      [
        'interceptor',
        'timing',
        ['timing/timing.interceptor.ts', 'timing/timing.interceptor.spec.ts'],
        'export class TimingInterceptor implements Interceptor',
      ],
      [
        'pipe',
        'parse-id',
        ['parse-id/parse-id.pipe.ts', 'parse-id/parse-id.pipe.spec.ts'],
        'export const ParseIdPipe = z.object({',
      ],
      [
        'filter',
        'http-error',
        ['http-error/http-error.filter.ts', 'http-error/http-error.filter.spec.ts'],
        '@Catch(HttpException)',
      ],
      [
        'middleware',
        'logger',
        ['logger/logger.middleware.ts', 'logger/logger.middleware.spec.ts'],
        'implements Middleware',
      ],
      [
        'decorator',
        'roles',
        ['roles/roles.decorator.ts'],
        'export const Roles = (...args: string[]) => SetMetadata(ROLES_KEY, args);',
      ],
      [
        'gateway',
        'chat',
        ['chat/chat.gateway.ts', 'chat/chat.gateway.spec.ts'],
        "@WebSocketGateway('/ws/chat')",
      ],
      [
        'processor',
        'audio',
        ['audio/audio.processor.ts', 'audio/audio.processor.spec.ts'],
        "export const AudioQueue = defineQueue('audio', {",
      ],
      [
        'listener',
        'order-created',
        ['order-created/order-created.listener.ts', 'order-created/order-created.listener.spec.ts'],
        "@OnEvent('order.created')",
      ],
      [
        'task',
        'cleanup',
        ['cleanup/cleanup.task.ts', 'cleanup/cleanup.task.spec.ts'],
        "@Cron('0 * * * *')",
      ],
      [
        'health',
        'stripe',
        ['health/stripe.health.ts', 'health/stripe.health.spec.ts'],
        "export const stripeCheck = custom(\n  'stripe',",
      ],
      [
        'mail',
        'welcome',
        ['emails/welcome.tsx'],
        'export function Welcome({ name }: WelcomeProps)',
      ],
    ];

    for (const [schematic, name, expected, snippet] of cases) {
      const r = await g(schematic, name);

      expect(r.code).toBe(0);

      for (const f of expected) expect(existsSync(join(app, 'src', f))).toBe(true);

      expect(await read(join('src', expected[0]!))).toContain(snippet);
    }

    const module = await read('src/app.module.ts');

    expect(module).toContain(
      'providers: [AppService, ChatGateway, AudioProcessor, OrderCreatedListener, CleanupTask],',
    );
    expect(module).not.toContain('RolesGuard');
  });

  test('errors: unknown schematic, missing name, bad names', async () => {
    expect((await g('widget', 'x')).err).toContain('Unknown schematic "widget"');
    expect((await g('service')).err).toContain('Missing name: bunavel generate service <name>');
    expect((await g('service', '9lives')).err).toContain('Invalid name "9lives"');
    expect((await g('service', '../x')).err).toContain('Invalid name');
    expect((await g('service', 'x', '--path', '../../outside')).err).toContain(
      '--path must stay inside the workspace',
    );
    expect((await g('service', 'x', '--bogus')).err).toContain('Unknown option --bogus.');
  });
});

// The published `bunavel` as users get it: scripts/pack-bunavel.ts assembles it, `bun pm pack`
// packs it, and a fresh project outside the repo installs the tarball with no workspace links
// and no optional peers. Every entry loads (or names the peer it needs), the bin runs, and
// `bunavel build` bundles an app. BUNAVEL_SKIP_PACK=1 skips this file.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, sh, tempDir } from './fixtures/cli-harness';

const skip = Boolean(process.env.BUNAVEL_SKIP_PACK);
const { dir: base, cleanup } = tempDir('bunavel-pack-');
const bun = process.execPath;
const out = join(base, 'bunavel');
const app = join(base, 'app');
const bin = join(app, 'node_modules', '.bin', 'bunavel');
const T = 120_000;

afterAll(cleanup);

/** The entries that can't load without their optional peers, and the error each gives. */
const NEEDS_PEERS: Record<string, string> = {
  'bunavel/inngest': 'bunavel/inngest needs inngest: bun add inngest',
  'bunavel/inngest/testing': 'bunavel/inngest needs inngest: bun add inngest',
  'bunavel/queue': 'bunavel/queue needs bullmq and ioredis: bun add bullmq ioredis',
  'bunavel/graphql': 'bunavel/graphql needs graphql and graphql-ws: bun add graphql graphql-ws',
  'bunavel/typeorm': 'bunavel/typeorm needs typeorm: bun add typeorm',
  'bunavel/mongoose': 'bunavel/mongoose needs mongoose: bun add mongoose',
  // Imports drizzle-orm statically, so drizzle-kit (jiti under Node) and the app share one copy:
  // a load through require() for a friendly error gives the columns a second one.
  'bunavel/drizzle/pg': "Cannot find package 'drizzle-orm'",
};

/** Runs `code` as a module of the app, in a process of its own. */
async function run(name: string, code: string): Promise<string> {
  writeFileSync(join(app, name), code);

  return (await sh([bun, name], app)).trim();
}

const manifest = () =>
  Bun.file(join(app, 'node_modules/bunavel/package.json')).json() as Promise<{
    version: string;
    bin?: Record<string, string>;
    dependencies?: Record<string, string>;
    exports: Record<string, string>;
    peerDependencies: Record<string, string>;
    peerDependenciesMeta: Record<string, { optional?: boolean }>;
  }>;

describe.skipIf(skip)('the packed bunavel', () => {
  beforeAll(async () => {
    await sh([bun, join(REPO, 'scripts/pack-bunavel.ts'), '--out', out], REPO);
    const tarball = (await sh([bun, 'pm', 'pack', '--destination', base, '--quiet'], out)).trim();

    mkdirSync(join(app, 'src'), { recursive: true });
    writeFileSync(
      join(app, 'package.json'),
      JSON.stringify({
        name: 'packed-app',
        private: true,
        type: 'module',
        dependencies: { bunavel: `file:${tarball}` },
      }),
    );
    await sh([bun, 'install', '--no-progress'], app);
  }, T);

  test('the tarball installs alone: no @bunavel/* packages, every peer optional', async () => {
    expect(readdirSync(join(app, 'node_modules')).sort()).toEqual(['.bin', 'bunavel']);
    const pkg = await manifest();
    const peers = Object.keys(pkg.peerDependencies);

    expect(pkg.dependencies).toBeUndefined();
    // npm publish removes a bin whose path starts with './'.
    expect(Object.values(pkg.bin ?? {}).filter((p) => p.startsWith('./'))).toEqual([]);
    expect(peers.filter((p) => p.startsWith('@bunavel/'))).toEqual([]);
    expect(peers.filter((p) => !pkg.peerDependenciesMeta[p]?.optional)).toEqual([]);
  });

  test('plain bunavel loads with no optional peer installed', async () => {
    const code =
      "import { Bunavel, Module } from 'bunavel';\nconsole.log(typeof Bunavel, typeof Module);\n";

    expect(await run('plain.ts', code)).toBe('object function');
  });

  test(
    'every entry loads, or names the optional peer it needs',
    async () => {
      const specs = Object.keys((await manifest()).exports).map((key) =>
        key === '.' ? 'bunavel' : `bunavel${key.slice(1)}`,
      );
      const code = [
        'const results: Record<string, string> = {};',
        `for (const spec of ${JSON.stringify(specs)}) {`,
        "  try { await import(spec); results[spec] = 'ok'; }",
        '  catch (error) { results[spec] = (error as Error).message; }',
        '}',
        'console.log(JSON.stringify(results));',
      ].join('\n');
      const results = JSON.parse(await run('entries.ts', code)) as Record<string, string>;

      expect(specs).toHaveLength(52);

      for (const spec of specs) {
        const expected = NEEDS_PEERS[spec];

        if (expected)
          expect([spec, results[spec]]).toEqual([spec, expect.stringContaining(expected)]);
        else expect([spec, results[spec]]).toEqual([spec, 'ok']);
      }
    },
    T,
  );

  test(
    'the bin runs: --help, --version and info',
    async () => {
      const { version } = await manifest();

      expect(await sh([bin, '--help'], app)).toContain('build');
      expect((await sh([bin, '--version'], app)).trim()).toBe(version);
      const info = await sh([bin, 'info'], app);

      expect(info).toMatch(new RegExp(`^ {2}bunavel +${version.replaceAll('.', '\\.')}$`, 'm'));
      expect(info).not.toContain('@bunavel/');
    },
    T,
  );

  test(
    'bunavel build bundles an app, leaving a lazy entry without its peers external',
    async () => {
      writeFileSync(
        join(app, 'src', 'main.ts'),
        [
          "import { Bunavel, Module } from 'bunavel';",
          "import { HealthModule, queueCheck } from 'bunavel/health';",
          '',
          '@Module({ imports: [HealthModule.forRoot({ path: null, logger: false })] })',
          'class AppModule {}',
          '',
          'const ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });',
          "console.log('built app ran', typeof queueCheck);",
          'await ctx.close();',
        ].join('\n'),
      );

      const log = await sh([bin, 'build'], app);
      const bundle = await Bun.file(join(app, 'dist', 'main.js')).text();

      expect(log).not.toContain('error');
      // health loads the queue package lazily; without bullmq it stays out, by its public name.
      expect(bundle).toContain('"bunavel/queue"');
      expect(bundle).not.toContain('src/internal/queue');
      expect((await sh([bun, join('dist', 'main.js')], app)).trim()).toBe('built app ran function');
    },
    T,
  );

  test(
    'an app type-checks against the packed sources (relative paths and module augmentation)',
    async () => {
      // The repo's TypeScript and Bun types: the app installs nothing but bunavel.
      writeFileSync(
        join(app, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'ESNext',
            lib: ['ESNext', 'esnext.decorators'],
            module: 'Preserve',
            moduleResolution: 'bundler',
            strict: true,
            noUncheckedIndexedAccess: true,
            skipLibCheck: true,
            noEmit: true,
            types: ['bun'],
            typeRoots: [join(REPO, 'node_modules', '@types')],
          },
          include: ['typed.ts'],
        }),
      );
      writeFileSync(
        join(app, 'typed.ts'),
        [
          "import { Bunavel, Controller, Get, Module } from 'bunavel';",
          "import { HealthModule } from 'bunavel/health';",
          "import { ClientsModule, MessagePattern, Transport } from 'bunavel/microservices';",
          "import { SqlModule } from 'bunavel/sql';",
          '',
          "@Controller('/')",
          'class AppController {',
          '  @Get()',
          "  hello() { return 'hi'; }",
          '',
          "  @MessagePattern('sum')",
          '  sum(data: number[]) { return data.reduce((a, b) => a + b, 0); }',
          '}',
          '',
          '@Module({',
          '  imports: [',
          '    HealthModule.forRoot({ path: null }),',
          "    ClientsModule.register([{ name: 'X', transport: Transport.TCP }]),",
          '    SqlModule,',
          '  ],',
          '  controllers: [AppController],',
          '})',
          'class AppModule {}',
          '',
          'const app = await Bunavel.create(AppModule);',
          '// From bunavel/microservices, through its augmentation of the application type.',
          'app.connectMicroservice({ transport: Transport.TCP });',
        ].join('\n'),
      );

      // Users' own compilers check the shipped sources: TypeScript 7, and 6 (the `typescript`
      // package here is the TS 6 compatibility package, see CONTRIBUTING).
      await sh([bun, join(REPO, 'node_modules/@typescript/native/bin/tsc'), '-p', '.'], app);
      await sh([bun, join(REPO, 'node_modules/typescript/bin/tsc6'), '-p', '.'], app);
    },
    T,
  );
});

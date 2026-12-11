// End to end in temp folders: `bunavel new` → bun install (bunavel and every other dependency
// linked from this repo, so no registry) → bun check → bun test → start → requests; then
// generate, build, build --compile, and a monorepo with two apps and a shared library.
// BUNAVEL_SKIP_E2E=1 skips this file.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BIN,
  bunInstall,
  launchOnFreePort,
  killAll,
  launch,
  linkDependencies,
  sh,
  tempDir,
} from './fixtures/cli-harness';

const skip = Boolean(process.env.BUNAVEL_SKIP_E2E);
const { dir: base, cleanup } = tempDir('bunavel-cli-e2e-');

afterAll(() => {
  killAll();
  cleanup();
});

const bun = process.execPath;
/** The real bin in a fresh process each time, as users run it. */
const ok = (args: string[], cwd: string) => sh([bun, BIN, ...args], cwd);
const T = 60_000;

describe.skipIf(skip)('standard app', () => {
  const app = join(base, 'shop');

  beforeAll(async () => {
    await ok(['new', 'shop', '--skip-install', '--skip-git'], base);
    // React Email for the mail template schematic below.
    await linkDependencies(app, ['react', 'react-dom', 'react-email', '@types/react']);
    await bunInstall(app);
  }, T);

  test(
    'new: typechecks, tests pass, starts and serves the sample route',
    async () => {
      expect(await sh([bun, 'check'], app)).toContain('No type errors');
      expect(await sh([bun, 'test'], app)).toContain('2 pass');
      const server = await launchOnFreePort((port) =>
        launch([bun, BIN, 'start', '--port', String(port)], app),
      );

      try {
        expect(server.url).toBe(`http://localhost:${server.port}`);
        const res = await fetch(`${server.url}/`);

        expect(res.status).toBe(200);
        expect(await res.text()).toBe('Hello World!');
      } finally {
        await server.stop();
      }
    },
    T,
  );

  test(
    'generate resource: still typechecks and its CRUD spec passes',
    async () => {
      await ok(['g', 'resource', 'products'], app);
      expect(await sh([bun, 'check'], app)).toContain('No type errors');
      expect(await sh([bun, 'test'], app)).toContain('4 pass');
    },
    T,
  );

  test(
    'every other schematic: generated code typechecks against the real APIs and its specs pass',
    async () => {
      for (const [schematic, name] of [
        ['module', 'billing'],
        ['controller', 'billing'],
        ['service', 'billing'],
        ['guard', 'roles'],
        ['interceptor', 'timing'],
        ['pipe', 'parse-id'],
        ['filter', 'http-error'],
        ['middleware', 'logger'],
        ['decorator', 'roles'],
        ['gateway', 'chat'],
        ['processor', 'audio'],
        ['listener', 'order-created'],
        ['task', 'cleanup'],
        ['health', 'stripe'],
        ['mail', 'welcome'],
      ]) {
        await ok(['g', schematic!, name!], app);
      }

      expect(await sh([bun, 'check'], app)).toContain('No type errors');
      const out = await sh([bun, 'test'], app);

      expect(out).toContain(' 0 fail');
    },
    T,
  );

  test(
    'build: a Bun.build bundle that serves',
    async () => {
      expect(await ok(['build', '--minify', '--sourcemap'], app)).toContain('Built shop (bundle)');
      const server = await launchOnFreePort((port) =>
        launch([bun, 'dist/main.js'], app, { PORT: String(port) }),
      );

      try {
        expect(await (await fetch(`${server.url}/products`)).json()).toEqual([]);
        const bad = await fetch(`${server.url}/products`, {
          method: 'POST',
          body: '{"name":""}',
          headers: { 'content-type': 'application/json' },
        });

        expect(bad.status).toBe(400);
      } finally {
        await server.stop();
      }
    },
    T,
  );

  test(
    'build --compile --minify --bytecode: a single executable that serves from anywhere',
    async () => {
      // With build.assets, files the app reads at runtime land next to the executable.
      writeFileSync(join(app, 'public.txt'), 'static');
      writeFileSync(
        join(app, 'bunavel.assets.json'),
        JSON.stringify({ sourceRoot: 'src', entryFile: 'main', build: { assets: ['public.txt'] } }),
      );
      expect(
        await ok(
          ['build', '--compile', '--minify', '--bytecode', '-c', 'bunavel.assets.json'],
          app,
        ),
      ).toContain('Built shop (executable)');
      expect(await Bun.file(join(app, 'dist', 'public.txt')).text()).toBe('static');
      const server = await launchOnFreePort((port) =>
        launch([join(app, 'dist', 'shop')], base, { PORT: String(port) }),
      );

      try {
        expect(await (await fetch(`${server.url}/`)).text()).toBe('Hello World!');
        const created = await fetch(`${server.url}/products`, {
          method: 'POST',
          body: '{"name":"Desk"}',
          headers: { 'content-type': 'application/json' },
        });

        expect(await created.json()).toEqual({ id: 1, name: 'Desk' });
      } finally {
        await server.stop();
      }
    },
    T,
  );

  test(
    'lazy optional peers (react, bullmq, inngest/connect, better-auth) survive bundle and compile',
    async () => {
      writeFileSync(
        join(app, 'src', 'lazy.ts'),
        `import { Bunavel, Module, inject } from 'bunavel';
import { bunPassword } from 'bunavel/auth/better-auth';
import { HealthModule, memoryCheck } from 'bunavel/health';
import { InngestModule } from 'bunavel/inngest';
import { MailModule, Mailer, logTransport, template } from 'bunavel/mail';
import { QueueModule } from 'bunavel/queue';
import { Welcome } from './emails/welcome';

void [bunPassword, InngestModule, QueueModule];

@Module({
  imports: [
    MailModule.forRoot({ from: 'shop@example.com', transport: logTransport() }),
    HealthModule.forRoot({ checks: [memoryCheck({ rss: '8gb' })] }),
  ],
})
class LazyModule {}

const app = await Bunavel.create(LazyModule);
const server = await app.listen();
// React and React Email load here, on first use, not at boot.
const message = await app.get(Mailer).prepare({ to: 'ada@example.com', subject: 'Hi', react: template(Welcome, { name: 'Ada' }) });
console.log('RENDERED', message.html?.includes('Hello, Ada'), \`running on \${server.url}\`);
void inject;
`,
      );
      writeFileSync(
        join(app, 'bunavel.lazy.json'),
        JSON.stringify({ sourceRoot: 'src', entryFile: 'lazy', build: { outdir: 'dist-lazy' } }),
      );
      expect(await sh([bun, 'check'], app)).toContain('No type errors');

      for (const compile of [false, true]) {
        await ok(['build', '-c', 'bunavel.lazy.json', ...(compile ? ['--compile'] : [])], app);
        const cmd = compile
          ? [join(app, 'dist-lazy', 'shop')]
          : [bun, join(app, 'dist-lazy', 'lazy.js')];
        const server = await launchOnFreePort((port) => launch(cmd, base, { PORT: String(port) }));

        try {
          expect(server.output()).toContain('RENDERED true');
          const ready = await fetch(`${server.url}/health/ready`);

          expect(ready.status).toBe(200);
        } finally {
          await server.stop();
        }
      }
    },
    T,
  );
});

describe.skipIf(skip)('monorepo', () => {
  const root = join(base, 'hub');
  const sharedController = (app: string) => `import { Controller, Get, inject } from 'bunavel';
import { SharedService } from '@app/shared';

@Controller('/info')
export class InfoController {
  private readonly shared = inject(SharedService);

  @Get('/')
  info() {
    return { app: '${app}', from: this.shared.describe() };
  }
}
`;

  beforeAll(async () => {
    await ok(['new', 'hub', '--skip-install', '--skip-git'], base);
    await ok(['g', 'app', 'admin'], root);
    await ok(['g', 'library', 'shared'], root);

    // Both apps use the library: a controller each, and SharedModule imported.
    for (const app of ['hub', 'admin']) {
      await ok(['g', 'controller', 'info', '-p', app, '--no-spec'], root);
      writeFileSync(
        join(root, 'apps', app, 'src', 'info', 'info.controller.ts'),
        sharedController(app),
      );
      const module = join(root, 'apps', app, 'src', 'app.module.ts');
      const src = await Bun.file(module).text();

      writeFileSync(
        module,
        `import { SharedModule } from '@app/shared';\n${src.replace('@Module({', '@Module({\n  imports: [SharedModule],')}`,
      );
    }

    await linkDependencies(root);
    await bunInstall(root);
  }, T);

  test(
    'both apps typecheck against the library, and every test passes',
    async () => {
      for (const app of ['hub', 'admin']) {
        expect(await sh([bun, 'check', '-p', `apps/${app}/tsconfig.app.json`], root)).toContain(
          'No type errors',
        );
      }

      expect(await sh([bun, 'check'], root)).toContain('No type errors');
      const out = await sh([bun, 'test'], root);

      expect(out).toContain(' 0 fail');
      expect(out).toMatch(/[5-9] pass/);
    },
    T,
  );

  test(
    'start runs each app on its own port, both using @app/shared',
    async () => {
      const hub = await launchOnFreePort((port) =>
        launch([bun, BIN, 'start', '--port', String(port)], root),
      );
      const admin = await launchOnFreePort((port) =>
        launch([bun, BIN, 'start', 'admin', '--port', String(port)], root),
      );

      try {
        expect(await (await fetch(`${hub.url}/info`)).json()).toEqual({
          app: 'hub',
          from: '@app/shared',
        });
        expect(await (await fetch(`${admin.url}/info`)).json()).toEqual({
          app: 'admin',
          from: '@app/shared',
        });
        expect(hub.output()).toContain('Starting hub: bun apps/hub/src/main.ts');
      } finally {
        await Promise.all([hub.stop(), admin.stop()]);
      }
    },
    T,
  );

  test(
    'build admin bundles the library into dist/apps/admin',
    async () => {
      expect(await ok(['build', 'admin'], root)).toContain('dist/apps/admin');
      const server = await launchOnFreePort((port) =>
        launch([bun, 'dist/apps/admin/main.js'], root, { PORT: String(port) }),
      );

      try {
        expect(await (await fetch(`${server.url}/info`)).json()).toEqual({
          app: 'admin',
          from: '@app/shared',
        });
      } finally {
        await server.stop();
      }
    },
    T,
  );
});

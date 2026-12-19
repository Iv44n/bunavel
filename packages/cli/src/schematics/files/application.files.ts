import { COMPILER_OPTIONS } from '../../cli.constants';

/** The starter app: `bunavel new` writes it to `src/`, `generate app` to `apps/<name>/src/`. */
export const mainTs = () => `import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);
app.enableShutdownHooks();
// Port: $BUN_PORT, $PORT or $NODE_PORT, else 3000.
const server = await app.listen();
console.log(\`Application is running on \${server.url}\`);
`;

export const appModuleTs = () => `import { Module } from 'bunavel';
import { AppController } from './app.controller';
import { AppService } from './app.service';

@Module({
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
`;

export const appControllerTs = () => `import { Controller, Get, inject } from 'bunavel';
import { AppService } from './app.service';

@Controller()
export class AppController {
  private readonly appService = inject(AppService);

  @Get('/')
  getHello() {
    return this.appService.getHello();
  }
}
`;

export const appServiceTs = (greeting = 'Hello World!') => `import { Injectable } from 'bunavel';

@Injectable()
export class AppService {
  getHello(): string {
    return '${greeting}';
  }
}
`;

export const appControllerSpecTs = () => `import { describe, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  test('returns what AppService says', async () => {
    await using app = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    })
      .overrideProvider(AppService)
      .useValue({ getHello: () => 'Hello from a fake' })
      .compile();
    await request(app).get('/').expect(200, 'Hello from a fake');
  });
});
`;

export const appE2eSpecTs = (
  modulePath = '../src/app.module',
) => `import { describe, test } from 'bun:test';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '${modulePath}';

describe('AppController (e2e)', () => {
  test('GET /', async () => {
    await using app = await Test.createTestingModule(AppModule).compile();
    await request(app).get('/').expect(200, 'Hello World!');
  });
});
`;

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

/** The root tsconfig: TC39 decorators (no experimentalDecorators), bundler resolution, Bun types. */
export const tsconfigJson = (include: string[], paths?: Record<string, string[]>) =>
  json({
    compilerOptions: {
      ...COMPILER_OPTIONS,
      ...(paths && Object.keys(paths).length ? { paths } : {}),
    },
    include,
  });

/** A project's own tsconfig for `tsc -p` (tsconfig.app.json / tsconfig.lib.json). */
export const projectTsconfigJson = () =>
  json({ extends: '../../tsconfig.json', include: ['src', 'test'] });

export const gitignore = () => `node_modules/
dist/
*.tsbuildinfo
.env
.env.*
!.env.example
.DS_Store
.bunavel_repl_history
`;

export interface PackageJsonInput {
  name: string;
  bunavelVersion: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

export const packageJson = ({
  name,
  bunavelVersion,
  dependencies,
  devDependencies,
}: PackageJsonInput) =>
  json({
    name,
    version: '0.0.1',
    private: true,
    type: 'module',
    scripts: {
      start: 'bunavel start',
      'start:dev': 'bunavel start --watch',
      'start:debug': 'bunavel start --watch --debug',
      build: 'bunavel build',
      'build:compile': 'bunavel build --compile --minify --bytecode',
      'start:prod': 'bun dist/main.js',
      test: 'bun test',
      typecheck: 'bun check',
    },
    dependencies: { bunavel: bunavelVersion, ...dependencies },
    devDependencies,
  });

export const readme = (name: string, pm: string) => `# ${name}

A bunavel app.

\`\`\`sh
${pm} install
${pm} run start:dev     # bun --watch
${pm} test
${pm} run build         # Bun.build bundle in dist/
\`\`\`
`;

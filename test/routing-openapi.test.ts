// OpenAPI documents of apps with a global prefix and versions: prefixed and versioned paths,
// one operation id per version, and `version` for header versions sharing a path.
import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Controller, Get, Module, Version, type Application, type Ctx } from 'bunavel';
import { OpenApiModule } from 'bunavel/openapi';

const apps: Application[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

@Controller('users')
class Users {
  @Get(':id')
  find(ctx: Ctx<':id'>) {
    return { id: ctx.params.id };
  }
}

@Controller('health')
class Health {
  @Get()
  ok() {
    return 'up';
  }
}

async function make(setup: (app: Application) => void, controllers: Function[]) {
  @Module({ controllers: controllers as never })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  setup(app);
  apps.push(app);

  return app;
}

describe('OpenAPI', () => {
  @Controller('pets')
  class Pets {
    @Get(':id')
    @Version(['1', '2'])
    find() {
      return {};
    }

    @Get()
    list() {
      return [];
    }
  }

  test('paths carry the prefix and the URI version', async () => {
    const app = await make(
      (a) => {
        a.setGlobalPrefix('api');
        a.enableVersioning({ type: 'uri' });
      },
      [Pets, Health],
    );
    const doc = OpenApiModule.createDocument(app);

    expect(Object.keys(doc.paths).sort()).toEqual([
      '/api/health',
      '/api/pets',
      '/api/v1/pets/{id}',
      '/api/v2/pets/{id}',
    ]);
    expect(doc.paths['/api/v1/pets/{id}']!.get!.operationId).toBe('Pets_find_v1');
    expect(doc.paths['/api/v2/pets/{id}']!.get!.operationId).toBe('Pets_find_v2');
  });

  test('header versions share a path: `version` documents one', async () => {
    const app = await make(
      (a) => {
        a.setGlobalPrefix('api');
        a.enableVersioning({ type: 'header', header: 'x-api-version' });
      },
      [Pets],
    );
    const v2 = OpenApiModule.createDocument(app, { version: '2' });

    expect(Object.keys(v2.paths).sort()).toEqual(['/api/pets', '/api/pets/{id}']);
    expect(v2.paths['/api/pets/{id}']!.get!.operationId).toBe('Pets_find_v2');
    const warn = console.warn;
    const warnings: string[] = [];

    console.warn = (m: string) => void warnings.push(m);

    try {
      const all = OpenApiModule.createDocument(app);

      expect(all.paths['/api/pets/{id}']!.get!.operationId).toBe('Pets_find_v1');
    } finally {
      console.warn = warn;
    }

    expect(warnings.join('\n')).toContain("GET /api/pets/:id (version '2') shares its path");
  });

  test('the document and docs page stay where setup() put them', async () => {
    const app = await make(
      (a) => {
        a.setGlobalPrefix('api');
        OpenApiModule.setup(a);
      },
      [Users, Health],
    );
    const doc = (await (await app.handle('/openapi.json')).json()) as { paths: object };

    expect(Object.keys(doc.paths)).toContain('/api/users/{id}');
    expect((await app.handle('/docs')).status).toBe(200);
  });
});

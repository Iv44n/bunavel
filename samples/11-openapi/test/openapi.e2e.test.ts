import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/app.setup';

type Operation = {
  operationId: string;
  security?: Record<string, string[]>[];
  responses: Record<string, unknown>;
  parameters?: { name: string; in: string; required: boolean }[];
  deprecated?: boolean;
};
type Document = {
  openapi: string;
  info: { title: string };
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown>; securitySchemes: Record<string, unknown> };
};

const compile = async () => setupApp(await Test.createTestingModule(AppModule).compile());

describe('GET /openapi.json', () => {
  test('documents every route from its schemas and decorators', async () => {
    await using app = await compile();
    const doc = await request(app).get('/openapi.json').expect(200).json<Document>();

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.title).toBe('Cats');
    expect(Object.keys(doc.paths)).toEqual(['/cats', '/cats/{id}']); // stats is excluded
    expect(Object.keys(doc.components.schemas)).toEqual(
      expect.arrayContaining(['Cat', 'CreateCat']),
    );

    const list = doc.paths['/cats']?.get;

    expect(list?.operationId).toBe('CatsController_list');
    expect(list?.parameters?.map((p) => `${p.in}:${p.name}`)).toEqual([
      'query:breed',
      'query:limit',
    ]);
    expect(list?.security).toBeUndefined(); // open route
    expect(doc.paths['/cats/{id}']?.delete?.deprecated).toBe(true);
  });

  test('guarded routes carry the bearer requirement and 401/403 responses', async () => {
    await using app = await compile();
    const doc = await request(app).get('/openapi.json').json<Document>();
    const create = doc.paths['/cats']?.post;

    expect(doc.components.securitySchemes).toEqual({ bearer: { type: 'http', scheme: 'bearer' } });
    expect(create?.security).toEqual([{ bearer: [] }]);
    expect(Object.keys(create?.responses ?? {})).toEqual(['201', '400', '401', '403']);
  });
});

describe('GET /docs', () => {
  test('serves the Scalar reference page pointing at the document', async () => {
    await using app = await compile();
    const html = await request(app)
      .get('/docs')
      .expect(200)
      .expect('content-type', /text\/html/)
      .text();

    expect(html).toContain('/openapi.json');
    expect(html).toContain('@scalar/api-reference');
  });
});

describe('the documented API works as documented', () => {
  test('an excluded endpoint still works', async () => {
    await using app = await compile();

    await request(app).get('/cats/internal/stats').expect(200, { count: 1 });
  });

  test('open reads, guarded writes', async () => {
    await using app = await compile();

    await request(app)
      .get('/cats')
      .expect(200, [{ id: 1, name: 'Tom', age: 3, breed: 'Tabby' }]);
    await request(app).post('/cats').send({ name: 'Kitty', age: 1 }).expect(401);
    await request(app)
      .post('/cats')
      .set('authorization', 'Bearer secret')
      .send({ name: 'Kitty', age: 1 })
      .expect(201, { id: 2, name: 'Kitty', age: 1, breed: 'Other' });
  });
});

describe('src/generate-openapi.ts', () => {
  test('writes the same document to a file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sample-11-'));
    const out = join(dir, 'openapi.json');

    try {
      const run = Bun.spawnSync([
        process.execPath,
        join(import.meta.dir, '..', 'src', 'generate-openapi.ts'),
        out,
      ]);

      expect(run.exitCode).toBe(0);

      const written = (await Bun.file(out).json()) as Document;

      await using app = await compile();
      const served = await request(app).get('/openapi.json').json<Document>();

      expect(written).toEqual(served);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

import { afterAll, beforeAll, describe, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { validEnv } from './env';

describe('settings API', () => {
  let app: TestingModule;

  beforeAll(async () => {
    // The config is validated against this env instead of process.env.
    app = await Test.createTestingModule({ imports: [AppModule.forRoot(validEnv)] }).compile();
    await app.init();
  });

  afterAll(() => app?.close());

  test('GET /settings shows the parsed config without secrets', async () => {
    await request(app)
      .get('/settings')
      .set('x-api-key', 'test-key-123')
      .expect(200, {
        app: { name: 'Cats API', env: 'test', features: ['adoption', 'search'] },
        db: { host: 'db.internal:5432', database: 'cats', poolMax: 5 },
        mail: { from: 'Cats API <noreply@example.com>', sandbox: false },
      });
  });

  test('the guard compares x-api-key with API_KEY from the config', async () => {
    await request(app).get('/settings').expect(401);
    await request(app).get('/settings').set('x-api-key', 'wrong').expect(401);
  });

  test('FEATURES is parsed into a list', async () => {
    await request(app)
      .get('/settings/features/search')
      .expect(200, { feature: 'search', enabled: true });
    await request(app)
      .get('/settings/features/billing')
      .expect(200, { feature: 'billing', enabled: false });
  });
});

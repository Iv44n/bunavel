import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Controller, Get, LazyModuleLoader, Module } from 'bunavel';
import { Test, request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

const compile = () => Test.createTestingModule(AppModule).compile();

describe('LazyModuleLoader', () => {
  test('nothing loads at boot; the first request loads ReportsModule once', async () => {
    await using app = await compile();

    await request(app).get('/status').expect(200, { events: [] });

    await request(app)
      .get('/reports/summary')
      .expect(200, { kind: 'summary', currency: 'EUR', total: 4040, months: 3 });
    await request(app)
      .get('/reports/sales')
      .expect((res) => expect(res.body).toMatchObject({ kind: 'sales', currency: 'EUR' }));

    await request(app)
      .get('/status')
      .expect(200, { events: ['ReportsModule loaded'] });
  });

  test('concurrent first requests share one load', async () => {
    await using app = await compile();

    await Promise.all([
      request(app).get('/reports/sales').expect(200),
      request(app).get('/reports/summary').expect(200),
      request(app).get('/reports/sales').expect(200),
    ]);
    await request(app)
      .get('/status')
      .expect(200, { events: ['ReportsModule loaded'] });
  });

  test('each app has its own lazily loaded instances', async () => {
    await using first = await compile();
    await using second = await compile();

    await request(first).get('/reports/sales').expect(200);
    await request(second).get('/status').expect(200, { events: [] });
  });

  test('a module with controllers cannot be loaded lazily', async () => {
    @Controller('late')
    class LateController {
      @Get('/')
      hello() {
        return 'too late';
      }
    }

    @Module({ controllers: [LateController] })
    class LateModule {}

    await using app = await compile();

    await expect(app.get(LazyModuleLoader).load(() => LateModule)).rejects.toThrow('LateModule');
  });
});

describe('boot does not read the reports files', () => {
  test('a fresh process boots without evaluating reports.module.ts', () => {
    // Bun's require.cache also lists ES modules once they have been evaluated.
    const script = `
      import { Bunavel } from 'bunavel';
      import { AppModule } from './src/app.module';
      const app = await Bunavel.create(AppModule);
      await app.init();
      const has = (name) => Object.keys(require.cache).some((key) => key.includes(name));
      // app.module is the positive control: proves require.cache lists the ES modules loaded.
      console.log(has('app.module'), has('reports.module'));
      await app.close();
    `;
    const run = Bun.spawnSync([process.execPath, '-e', script], {
      cwd: join(import.meta.dir, '..'),
    });

    expect(run.stdout.toString().trim()).toBe('true false');
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Logger } from 'bunavel/logger';
import { captureLogs, testLoggerOptions, type LogCapture } from 'bunavel/logger/testing';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

const ADMIN = 'test-admin-token';

type Cat = { id: number; name: string; age: number };

describe('logging in the cats app', () => {
  let app: TestingModule;
  let logs: LogCapture;

  beforeAll(async () => {
    // The app's own logger options, writing nowhere, at level trace.
    app = await Test.createTestingModule({
      imports: [AppModule.forRoot({ logger: testLoggerOptions(), adminToken: ADMIN })],
    }).compile();
    await app.init();
    logs = captureLogs(app.get(Logger));
  });

  beforeEach(() => logs.clear());

  afterAll(() => app?.close());

  test('service lines carry the class context, the base fields and the request id', async () => {
    const res = await request(app)
      .post('/cats')
      .set('x-request-id', 'req-from-proxy-1')
      .send({ name: 'Tom', age: 3 })
      .expect(201);

    // The trusted incoming id is reused and echoed back.
    expect(res.headers.get('x-request-id')).toBe('req-from-proxy-1');

    const line = logs.find('cat created');

    expect(line?.context).toBe('CatsService');
    expect(line?.fields).toMatchObject({
      service: 'cats',
      requestId: 'req-from-proxy-1',
      catId: expect.any(Number),
      name: 'Tom',
    });
  });

  test('without an incoming id, a new one is made and echoed', async () => {
    const res = await request(app).post('/cats').send({ name: 'Felix', age: 2 }).expect(201);
    const id = res.headers.get('x-request-id');

    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(logs.find('cat created')?.fields.requestId).toBe(id);
  });

  test('each request gets an access line, with the fields the guard assigned', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Garfield', age: 5 })
      .expect(201)
      .json<Cat>();

    await request(app)
      .get(`/cats/${cat.id}`)
      .set('x-user', 'u-42')
      .set('user-agent', 'curl/8')
      .expect(200);
    await request(app).get('/cats/999').expect(404);

    const ok = logs.find(`GET /cats/${cat.id} 200`);
    const missing = logs.find('GET /cats/999 404');

    expect(ok?.level).toBe('info');
    expect(ok?.fields).toMatchObject({
      method: 'GET',
      route: '/cats/:id',
      status: 200,
      userId: 'u-42',
      userAgent: 'curl/8',
      durationMs: expect.any(Number),
    });
    // 4xx access lines are warnings.
    expect(missing?.level).toBe('warn');
    expect(logs.find('cat not found')?.level).toBe('debug');
  });

  test('the child logger adds its context and bindings; secrets are redacted', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Tom', age: 3 })
      .expect(201)
      .json<Cat>();

    await request(app)
      .post(`/cats/${cat.id}/adopt`)
      .send({ adopter: { name: 'Ann', phone: '+44 7700 900123' }, paymentToken: 'tok_123456' })
      .expect(200);

    const line = logs.find('cat adopted');

    expect(line?.context).toBe('audit');
    expect(line?.fields).toMatchObject({
      channel: 'adoptions',
      catId: cat.id,
      adopter: { name: 'Ann', phone: '[redacted]' },
      paymentToken: '[redacted]',
    });
    expect(logs.text()).not.toContain('tok_123456');
    expect(logs.text()).not.toContain('7700');
  });

  test('/health is skipped by the access log', async () => {
    await request(app).get('/health').expect(200, { status: 'ok' });
    expect(logs.find('GET /health')).toBeUndefined();
  });

  test('changing the level needs the admin token', async () => {
    await request(app).put('/admin/log-level').send({ level: 'silent' }).expect(401);
    await request(app)
      .put('/admin/log-level')
      .set('x-admin-token', 'wrong')
      .send({ level: 'silent' })
      .expect(401);
    await request(app)
      .get('/admin/log-level')
      .set('x-admin-token', ADMIN)
      .expect(200, { level: 'trace' });
  });

  test('the level can be changed at runtime', async () => {
    const cat = await request(app)
      .post('/cats')
      .send({ name: 'Tom', age: 3 })
      .expect(201)
      .json<Cat>();

    await request(app)
      .put('/admin/log-level')
      .set('x-admin-token', ADMIN)
      .send({ level: 'warn' })
      .expect(200, {
        level: 'warn',
      });
    logs.clear();
    await request(app).get(`/cats/${cat.id}`).expect(200);
    await request(app).get('/cats/999').expect(404);

    // The 200 access line (info) and the debug line are gone; the 404 warning stays.
    expect(logs.records.map((r) => r.msg)).toEqual([
      expect.stringMatching(/^GET \/cats\/999 404 /),
    ]);
    await request(app)
      .put('/admin/log-level')
      .set('x-admin-token', ADMIN)
      .send({ level: 'trace' })
      .expect(200);
  });
});

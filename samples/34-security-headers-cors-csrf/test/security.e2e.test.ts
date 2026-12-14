import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Bunavel, type Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { AppModule } from '../src/app.module';
import { configureSecurity } from '../src/security';
import { WEBHOOK_SECRET } from '../src/webhooks/webhooks.config';

// The SPA runs on another origin of the same site as the API.
const SPA = 'https://app.example.com';
let app: Application;

beforeAll(async () => {
  app = configureSecurity(await Bunavel.create(AppModule), {
    spaOrigin: SPA,
    csrfSecret: 'test-csrf-secret-0123456789',
  });
  await app.init();
});

afterAll(() => app.close());

/** A token from the API and the cookie it was issued with, as the SPA would hold them. */
async function csrf() {
  const res = await request(app).get('/api/csrf').expect(200);
  const { token } = res.body as { token: string };
  const cookie = res.headers.getSetCookie()[0]!.split(';')[0]!;

  return { token, cookie };
}

describe('security headers', () => {
  test('every response carries them, errors included', async () => {
    for (const path of ['/api/notes', '/missing']) {
      const res = await request(app).get(path);

      expect(res.headers.get('strict-transport-security')).toBe(
        'max-age=63072000; includeSubDomains',
      );
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    }
  });

  test("an inline script runs only with its response's nonce", async () => {
    const res = await request(app).get('/').expect(200);
    const nonce = /<script nonce="([^"]+)">/.exec(res.text)![1]!;

    expect(res.headers.get('content-security-policy')).toContain(
      `script-src 'self' 'nonce-${nonce}'`,
    );

    const other = await request(app).get('/').expect(200);

    expect(other.text).not.toContain(nonce);
  });
});

describe('CORS', () => {
  test('a preflight from the SPA is allowed, with credentials', async () => {
    await request(app)
      .options('/api/notes')
      .set({ origin: SPA, 'access-control-request-method': 'POST' })
      .expect(204)
      .expect('access-control-allow-origin', SPA)
      .expect('access-control-allow-credentials', 'true')
      .expect('access-control-max-age', '600');
  });

  test('other origins get no CORS headers', async () => {
    const res = await request(app).get('/api/notes').set('origin', 'https://evil.example');

    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('vary')).toContain('Origin');
  });

  test('@Cors(false) keeps a route from every other origin', async () => {
    const res = await request(app).get('/api/internal').set('origin', SPA).expect(200);

    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('CSRF', () => {
  test('a cross-site request is refused', async () => {
    const res = await request(app)
      .post('/api/notes')
      .set({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' })
      .send({ text: 'hi' })
      .expect(403);

    expect(res.body).toMatchObject({ reason: 'cross-origin' });
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  test('the SPA can read a CSRF 403: it carries the CORS headers', async () => {
    const res = await request(app)
      .post('/api/notes')
      .set({ origin: SPA, 'sec-fetch-site': 'same-site' })
      .send({ text: 'hi' })
      .expect(403)
      .expect('access-control-allow-origin', SPA)
      .expect('access-control-allow-credentials', 'true');

    expect(res.body).toMatchObject({ reason: 'token-missing' });
  });

  test('the SPA needs its token: missing, then sent in X-CSRF-Token', async () => {
    const spa = { origin: SPA, 'sec-fetch-site': 'same-site' };

    await request(app).post('/api/notes').set(spa).send({ text: 'hi' }).expect(403, {
      statusCode: 403,
      message: 'CSRF check failed: token missing',
      reason: 'token-missing',
    });

    const { token, cookie } = await csrf();
    const res = await request(app)
      .post('/api/notes')
      .set({ ...spa, cookie, 'x-csrf-token': token })
      .send({ text: 'hi' })
      .expect(201)
      .expect('access-control-allow-origin', SPA);

    expect(res.body).toEqual({ id: 1, text: 'hi' });
  });

  test('a token that does not match the cookie is refused', async () => {
    const { cookie } = await csrf();
    const { token } = await csrf();

    const res = await request(app)
      .post('/api/notes')
      .set({ cookie, 'x-csrf-token': token })
      .send({ text: 'hi' })
      .expect(403);

    expect(res.body).toMatchObject({ reason: 'token-mismatch' });
  });

  test('the server-rendered form posts its hidden _csrf field', async () => {
    const page = await request(app).get('/').expect(200);
    const field = /name="_csrf" value="([^"]+)"/.exec(page.text)![1]!;
    const cookie = page.headers.getSetCookie()[0]!.split(';')[0]!;
    const form = new URLSearchParams({ _csrf: field, nickname: '<Ada>' });

    const saved = await request(app)
      .post('/settings')
      .set({ cookie, 'sec-fetch-site': 'same-origin' })
      .send(form)
      .expect(200);

    expect(saved.text).toContain('Saved &lt;Ada&gt;');
  });

  test('@SkipCsrf(): the webhook checks its own signature instead', async () => {
    const body = JSON.stringify({ event: 'paid' });
    const sign = (secret: string) =>
      new Bun.CryptoHasher('sha256', secret).update(body).digest('hex');
    const signature = sign(app.get(WEBHOOK_SECRET));

    await request(app)
      .post('/webhooks/payments')
      .set('x-signature', signature)
      .send(body)
      .expect(200);
    // A short one, and one of the right length signed with another secret.
    await request(app).post('/webhooks/payments').set('x-signature', 'f00').send(body).expect(401);
    await request(app)
      .post('/webhooks/payments')
      .set('x-signature', sign('another-secret'))
      .send(body)
      .expect(401);
  });
});

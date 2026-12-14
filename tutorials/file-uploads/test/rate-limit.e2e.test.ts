import { describe, test } from 'bun:test';
import { request } from 'bunavel/testing';
import { bearer, createTestApp } from './helpers';

describe('rate limits', () => {
  test('RATE_LIMIT caps requests per route and minute, signed in or not', async () => {
    const { app, close } = await createTestApp({ rateLimit: 3 });

    try {
      for (let i = 0; i < 3; i++) await request(app).get('/files').expect(401);

      await request(app).get('/files').set('authorization', bearer('ada')).expect(429);
    } finally {
      await close();
    }
  });

  test('behind a proxy (TRUST_PROXY=1), each client address has its own budget', async () => {
    const { app, close } = await createTestApp({ rateLimit: 1, trustProxy: 1 });
    const from = (ip: string) => request(app).get('/files').set('x-forwarded-for', ip);

    try {
      await from('203.0.113.1').expect(401);
      await from('203.0.113.2').expect(401);
      await from('203.0.113.1').expect(429);
    } finally {
      await close();
    }
  });

  test('download links allow 30 requests a minute, whatever RATE_LIMIT says', async () => {
    const { app, close } = await createTestApp({ rateLimit: 1000 });

    try {
      for (let i = 0; i < 30; i++) await request(app).get('/links/guess.guess').expect(403);

      await request(app).get('/links/guess.guess').expect(429).expect('retry-after', /^\d+$/);
    } finally {
      await close();
    }
  });
});

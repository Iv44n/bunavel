import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { Tokens } from '../src/auth/tokens.service';
import { SECRET, bearer, createTestApp, upload } from './helpers';

let app: Application;
let close: () => Promise<void>;
let fileId: string;
const ada = bearer('ada');

beforeAll(async () => {
  ({ app, close } = await createTestApp());
  ({ id: fileId } = await request(app)
    .post('/files')
    .set('authorization', ada)
    .send(upload('report.csv', 'cat,age\nTom,3\n'))
    .expect(201)
    .json<{ id: string }>());
});

afterAll(() => close());

async function createLink(expiresIn: number): Promise<string> {
  const { url, expiresAt } = await request(app)
    .post(`/files/${fileId}/links`)
    .set('authorization', ada)
    .send({ expiresIn })
    .expect(201)
    .json<{ url: string; expiresAt: string }>();

  expect(url.startsWith('http://files.test/links/')).toBe(true);
  expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

  // The path, for request(app).
  return new URL(url).pathname;
}

describe('expiring download links', () => {
  test('a link downloads the file without a token, as an attachment', async () => {
    const path = await createLink(60);
    const text = await request(app)
      .get(path)
      .expect(200)
      .expect('x-content-type-options', 'nosniff')
      .expect('content-disposition', /^attachment; filename="report.csv"/)
      .text();

    expect(text).toBe('cat,age\nTom,3\n');
  });

  test('a link stops working once it expires', async () => {
    const path = await createLink(1);

    await request(app).get(path).expect(200);
    await Bun.sleep(1100);
    await request(app).get(path).expect(410, { statusCode: 410, message: 'This link has expired' });
  });

  test('an altered link answers 403', async () => {
    const path = await createLink(60);
    const [body, signature] = path.slice('/links/'.length).split('.');
    // Push the expiry far out, keeping the old signature.
    const payload = JSON.parse(Buffer.from(body!, 'base64url').toString());
    const longer = Buffer.from(JSON.stringify({ ...payload, exp: payload.exp + 86_400 }));

    await request(app)
      .get(`/links/${longer.toString('base64url')}.${signature}`)
      .expect(403, { statusCode: 403, message: 'This link is not valid' });
  });

  test('a user token is not a link', async () => {
    const user = new Tokens(SECRET).sign({ typ: 'user', sub: 'ada', exp: 9_999_999_999 });

    await request(app).get(`/links/${user}`).expect(403);
  });

  test('deleting the file makes its links stop working', async () => {
    const { id } = await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('temp.txt', 'soon gone'))
      .expect(201)
      .json<{ id: string }>();
    const { url } = await request(app)
      .post(`/files/${id}/links`)
      .set('authorization', ada)
      .send({})
      .expect(201)
      .json<{ url: string }>();

    await request(app).delete(`/files/${id}`).set('authorization', ada).expect(204);
    await request(app).get(new URL(url).pathname).expect(404);
  });

  test('expiresIn is limited to seven days', async () => {
    await request(app)
      .post(`/files/${fileId}/links`)
      .set('authorization', ada)
      .send({ expiresIn: 604_801 })
      .expect(400);
  });
});

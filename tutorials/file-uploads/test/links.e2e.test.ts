import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { loadConfig } from '../src/config/app-config';
import { SECRET, bearer, createTestApp, upload } from './helpers';

const hmac = (key: string, payload: string) =>
  new Bun.CryptoHasher('sha256', key).update(payload).digest('hex');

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

async function createLink(expiresIn: number, id = fileId): Promise<string> {
  const { url, expiresAt } = await request(app)
    .post(`/files/${id}/links`)
    .set('authorization', ada)
    .send({ expiresIn })
    .expect(201)
    .json<{ url: string; expiresAt: string }>();

  expect(url.startsWith(`http://files.test/links/files/${id}?`)).toBe(true);
  expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

  // The path and query, for request(app).
  const { pathname, search } = new URL(url);

  return pathname + search;
}

describe('expiring download links', () => {
  test('a link downloads the file without a token, as an attachment', async () => {
    const path = await createLink(60);
    const text = await request(app)
      .get(path)
      .expect(200)
      .expect('x-content-type-options', 'nosniff')
      .expect('content-disposition', /^attachment; filename="report.csv"/)
      .expect('cache-control', 'private, max-age=0')
      .text();

    expect(text).toBe('cat,age\nTom,3\n');
  });

  test('a link answers Range requests, so a download can resume', async () => {
    const path = await createLink(60);

    await request(app)
      .get(path)
      .set('range', 'bytes=8-')
      .expect(206, 'Tom,3\n')
      .expect('content-range', 'bytes 8-13/14');
  });

  test('a link stops working once it expires', async () => {
    const path = await createLink(1);

    await request(app).get(path).expect(200);
    await Bun.sleep(1100);
    await request(app).get(path).expect(403, 'Forbidden: the URL has expired');
  });

  test('an altered link answers 403', async () => {
    const path = await createLink(60);
    const url = new URL(path, 'http://files.test');

    // Push the expiry far out, keeping the old signature.
    url.searchParams.set('expires', String(Number(url.searchParams.get('expires')) + 86_400));
    await request(app)
      .get(url.pathname + url.search)
      .expect(403, 'Forbidden: invalid signature');
    // Ask for the file to be shown in the page instead of downloaded.
    await request(app)
      .get(path.replace(/disposition=[^&]+/, 'disposition=inline'))
      .expect(403);
  });

  test("a link opens only its own file, even another of the owner's", async () => {
    const { id } = await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('other.txt', 'other'))
      .expect(201)
      .json<{ id: string }>();

    await request(app)
      .get((await createLink(60)).replace(fileId, id))
      .expect(403);
  });

  test('deleting the file makes its links stop working', async () => {
    const { id } = await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('temp.txt', 'soon gone'))
      .expect(201)
      .json<{ id: string }>();
    const path = await createLink(3600, id);

    await request(app).delete(`/files/${id}`).set('authorization', ada).expect(204);
    await request(app).get(path).expect(404);
  });

  test('links are signed with a key derived from APP_SECRET, not APP_SECRET itself', async () => {
    const url = new URL(await createLink(60), 'http://files.test');
    const q = url.searchParams;
    // What LocalDisk signs: the serve path, the key, the expiry, the type and the disposition.
    const payload = JSON.stringify([
      '/links',
      url.pathname.slice('/links/'.length),
      Number(q.get('expires')),
      '',
      q.get('disposition'),
    ]);
    const derived = hmac(SECRET, 'download-links');

    expect(q.get('signature')).toBe(hmac(derived, payload));
    // A signature made with the token key itself doesn't open the file.
    q.set('signature', hmac(SECRET, payload));
    await request(app)
      .get(url.pathname + url.search)
      .expect(403);
  });

  test('a PUBLIC_URL with a path and a trailing slash serves links under that path', async () => {
    const { publicUrl } = loadConfig({ PUBLIC_URL: 'http://files.test/app/' });
    const other = await createTestApp({ publicUrl });

    try {
      const { id } = await request(other.app)
        .post('/files')
        .set('authorization', ada)
        .send(upload('a.txt', 'a'))
        .expect(201)
        .json<{ id: string }>();
      const { url } = await request(other.app)
        .post(`/files/${id}/links`)
        .set('authorization', ada)
        .send({})
        .expect(201)
        .json<{ url: string }>();
      const { pathname, search } = new URL(url);

      expect(pathname).toBe(`/app/links/files/${id}`);
      await request(other.app)
        .get(pathname + search)
        .expect(200, 'a');
    } finally {
      await other.close();
    }
  });

  test('expiresIn is limited to seven days', async () => {
    await request(app)
      .post(`/files/${fileId}/links`)
      .set('authorization', ada)
      .send({ expiresIn: 604_801 })
      .expect(400);
  });
});

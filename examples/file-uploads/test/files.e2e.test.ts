import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Application } from 'bunavel';
import { request } from 'bunavel/testing';
import { Tokens } from '../src/auth/tokens.service';
import type { StoredFile } from '../src/files/interfaces/stored-file.interface';
import { SECRET, bearer, createTestApp, upload } from './helpers';

let app: Application;
let root: string;
let close: () => Promise<void>;
const ada = bearer('ada');
const bob = bearer('bob');

beforeAll(async () => {
  ({ app, root, close } = await createTestApp());
});

afterAll(() => close());

async function uploadAs(auth: string, name: string, content: string): Promise<StoredFile> {
  return request(app)
    .post('/files')
    .set('authorization', auth)
    .send(upload(name, content))
    .expect(201)
    .json<StoredFile>();
}

describe('authentication', () => {
  test('no token, a forged token or an expired token answers 401', async () => {
    await request(app).get('/files').expect(401);

    const [body] = ada.slice('Bearer '.length).split('.');

    await request(app).get('/files').set('authorization', `Bearer ${body}.forged`).expect(401);
    await request(app).get('/files').set('authorization', bearer('ada', -1)).expect(401);
    // Signed with another secret.
    const other = new Tokens('another-secret-another-secret-another').sign({
      typ: 'user',
      sub: 'ada',
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    await request(app).get('/files').set('authorization', `Bearer ${other}`).expect(401);
  });

  test('GET /me answers with the user the token names', async () => {
    await request(app).get('/me').set('authorization', ada).expect(200, { id: 'ada' });
  });

  test('a download link token is not a bearer token', async () => {
    const link = new Tokens(SECRET).sign({ typ: 'link', file: 'x', exp: 9_999_999_999 });

    await request(app).get('/files').set('authorization', `Bearer ${link}`).expect(401);
  });
});

describe('files', () => {
  test('upload, list and download a file', async () => {
    const file = await uploadAs(ada, 'notes.txt', 'purr');

    expect(file).toMatchObject({ name: 'notes.txt', size: 4, type: 'text/plain;charset=utf-8' });
    // Stored under a key the server picked: users/<owner>/<id>.
    expect(await Bun.file(join(root, 'users/ada', file.id)).text()).toBe('purr');

    const list = await request(app).get('/files').set('authorization', ada).expect(200).json();

    expect(list).toContainEqual(file);

    const text = await request(app)
      .get(`/files/${file.id}`)
      .set('authorization', ada)
      .expect(200)
      .expect('x-content-type-options', 'nosniff')
      .expect('content-disposition', `attachment; filename="notes.txt"; filename*=UTF-8''notes.txt`)
      .text();

    expect(text).toBe('purr');
  });

  test("the client's file name never decides the storage key", async () => {
    const file = await uploadAs(ada, '../../Résumé.html', '<script>alert(1)</script>');

    expect(file.name).toBe('Résumé.html');
    expect(await readdir(join(root, 'users/ada'))).toContain(file.id);
    await request(app)
      .get(`/files/${file.id}`)
      .set('authorization', ada)
      .expect('content-type', /^text\/html/)
      .expect('x-content-type-options', 'nosniff')
      .expect(
        'content-disposition',
        `attachment; filename="R_sum_.html"; filename*=UTF-8''R%C3%A9sum%C3%A9.html`,
      );
  });

  test("another user can't list, download, link or delete Ada's file", async () => {
    const file = await uploadAs(ada, 'secret.txt', 'only for ada');

    const bobs = await request(app).get('/files').set('authorization', bob).expect(200).json();

    expect(bobs).toEqual([]);
    await request(app).get(`/files/${file.id}`).set('authorization', bob).expect(404);
    await request(app)
      .post(`/files/${file.id}/links`)
      .set('authorization', bob)
      .send({})
      .expect(404);
    await request(app).delete(`/files/${file.id}`).set('authorization', bob).expect(404);
    // Still there for Ada.
    await request(app)
      .get(`/files/${file.id}`)
      .set('authorization', ada)
      .expect(200, 'only for ada');
  });

  test('delete removes the record and the bytes', async () => {
    const file = await uploadAs(ada, 'gone.txt', 'bye');

    await request(app).delete(`/files/${file.id}`).set('authorization', ada).expect(204);
    await request(app).get(`/files/${file.id}`).set('authorization', ada).expect(404);
    expect(await Bun.file(join(root, 'users/ada', file.id)).exists()).toBe(false);
  });

  test('an id that is not a UUID is refused before any lookup', async () => {
    await request(app).get('/files/..%2F..%2Fetc').set('authorization', ada).expect(400);
  });
});

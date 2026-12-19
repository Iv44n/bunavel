import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

const SECRET = 'sample-41-test-secret-sample-41-test-secret';

// No service needed: the local disk writes to a temporary directory.
describe('files API, local disk', () => {
  let app: TestingModule;
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'sample-41-'));
    app = await Test.createTestingModule({
      imports: [AppModule.forRoot({ local: { root, url: '/downloads', secret: SECRET } })],
    }).compile();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  });

  /** A signed link to the file, from `/url`. */
  async function link(name: string, expiresIn = 60): Promise<string> {
    const body = await request(app)
      .get(`/files/local/${name}/url?expiresIn=${expiresIn}`)
      .expect(200)
      .json<{ url: string; expiresIn: number }>();

    expect(body.expiresIn).toBe(expiresIn);
    expect(body.url).toStartWith(`/downloads/files/${name}?`);

    return body.url;
  }

  test('upload, list and download a file', async () => {
    await request(app)
      .put('/files/local/notes.txt')
      .set('content-type', 'text/plain')
      .send('purr')
      .expect(201, { disk: 'local', name: 'notes.txt', size: 4 });

    expect(await Bun.file(join(root, 'files/notes.txt')).text()).toBe('purr');
    await request(app)
      .get('/files/local')
      .expect(200, [{ disk: 'local', name: 'notes.txt', size: 4 }]);
    // The content type comes from the extension.
    const text = await request(app)
      .get('/files/local/notes.txt')
      .expect(200)
      .expect('content-type', /^text\/plain/)
      .expect('x-content-type-options', 'nosniff')
      .expect('content-disposition', 'attachment; filename="notes.txt"')
      .text();

    expect(text).toBe('purr');
  });

  test('a signed link downloads the file without the controller, with Range support', async () => {
    await request(app).put('/files/local/song.txt').send('la la la').expect(201);
    const url = await link('song.txt');

    const text = await request(app)
      .get(url)
      .expect(200)
      .expect('content-type', /^text\/plain/)
      .expect('x-content-type-options', 'nosniff')
      .expect('content-disposition', 'attachment; filename="song.txt"')
      .expect('etag', /^".+"$/)
      .text();

    expect(text).toBe('la la la');
    const part = await request(app)
      .get(url)
      .set('range', 'bytes=3-4')
      .expect(206)
      .expect('content-range', 'bytes 3-4/8')
      .text();

    expect(part).toBe('la');
  });

  test('a changed or expired link answers 403, a deleted file 404', async () => {
    await request(app).put('/files/local/secret.txt').send('s').expect(201);
    await request(app).put('/files/local/other.txt').send('o').expect(201);
    const url = await link('secret.txt', 1);
    const expires = Number(new URL(url, 'http://x').searchParams.get('expires'));

    // Another file under the same signature, or a later expiry, doesn't verify.
    await request(app).get(url.replace('secret.txt', 'other.txt')).expect(403);
    await request(app)
      .get(url.replace(`expires=${expires}`, `expires=${expires + 3600}`))
      .expect(403);
    await request(app).get(url).expect(200);
    await Bun.sleep(1100);
    await request(app).get(url).expect(403);

    const fresh = await link('other.txt');

    await request(app).delete('/files/local/other.txt').expect(204);
    await request(app).get(fresh).expect(404);
  });

  test('a delete removes the file, and deleting it again succeeds', async () => {
    await request(app).put('/files/local/gone.json').send({ a: 1 }).expect(201);
    await request(app)
      .get('/files/local/gone.json')
      .expect(200, { a: 1 })
      .expect('content-type', /^application\/json/);
    await request(app).delete('/files/local/gone.json').expect(204);
    await request(app).delete('/files/local/gone.json').expect(204);
    await request(app).get('/files/local/gone.json').expect(404);
  });

  test('errors: unknown disk, bad name, copy to the same disk', async () => {
    await request(app).get('/files/s3').expect(404, {
      statusCode: 404,
      message: 'No disk "s3" (disks: local)',
    });
    await request(app).get('/files/local/..%2Fsecret').expect(400);
    await request(app).put('/files/local/a.txt').send('x').expect(201);
    await request(app).post('/files/local/a.txt/copy/local').expect(400, {
      statusCode: 400,
      message: 'Copy to another disk, not the same one',
    });
  });
});

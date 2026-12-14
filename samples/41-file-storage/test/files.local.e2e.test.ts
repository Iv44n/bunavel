import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

// No service needed: the local disk writes to a temporary directory.
describe('files API, local disk', () => {
  let app: TestingModule;
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'sample-41-'));
    app = await Test.createTestingModule({
      imports: [AppModule.forRoot({ localRoot: root })],
    }).compile();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  });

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

  test('errors: unknown disk, bad name, no presigning on the local disk', async () => {
    await request(app).get('/files/s3').expect(404, {
      statusCode: 404,
      message: 'No disk "s3" (disks: local)',
    });
    await request(app).get('/files/local/..%2Fsecret').expect(400);
    await request(app).put('/files/local/a.txt').send('x').expect(201);
    await request(app).get('/files/local/a.txt/url').expect(400, {
      statusCode: 400,
      message: "The local disk can't presign",
    });
    await request(app).post('/files/local/a.txt/copy/local').expect(400, {
      statusCode: 400,
      message: 'Copy to another disk, not the same one',
    });
  });
});

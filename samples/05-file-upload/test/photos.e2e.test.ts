import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

// A 1x1 transparent PNG.
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  ),
  (char) => char.charCodeAt(0),
);

const png = (name = 'cat.png') => new File([PNG], name);

const form = (entries: [string, string | File][]) => {
  const data = new FormData();

  for (const [key, value] of entries) data.append(key, value);

  return data;
};

describe('Photos (e2e)', () => {
  let app: TestingModule;
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sample-05-'));
    process.env.UPLOAD_DIR = dir; // read by PhotosModule's UPLOAD_DIR factory
    app = await Test.createTestingModule(AppModule).compile();
  });

  afterAll(async () => {
    await app.close();
    delete process.env.UPLOAD_DIR;
    await rm(dir, { recursive: true, force: true });
  });

  test('uploads one photo with validated text fields, then downloads it', async () => {
    const body = await request(app)
      .post('/photos')
      .send(
        form([
          ['photo', png()],
          ['caption', 'Tom asleep'],
          ['tags', 'sleepy'],
        ]),
      )
      .expect(201)
      .json<{ name: string; size: number; type: string; tags: string[] }>();

    expect(body).toMatchObject({ size: PNG.length, type: 'image/png', tags: ['sleepy'] });
    expect(body.name).toMatch(/^[\da-f-]{36}\.png$/);
    expect(await readdir(dir)).toContain(body.name);

    // request() reads bodies as text; app.handle() gives the raw Response for binary content.
    const res = await app.handle(`/photos/${body.name}`);

    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  test('a text file is refused by type and extension (files are checked before the body)', async () => {
    const body = await request(app)
      .post('/photos')
      .send(form([['photo', new File(['hello'], 'notes.txt')]]))
      .expect(400)
      .json<{ issues: { in: string; path: string; message: string }[] }>();

    expect(body.issues.map((issue) => `${issue.in}.${issue.path}: ${issue.message}`)).toEqual([
      "files.photo: File type 'text/plain' is not accepted (expected image/*)",
      "files.photo: File extension '.txt' is not accepted (expected .png, .jpg, .jpeg)",
    ]);
  });

  test('a missing caption is a body issue', async () => {
    await request(app)
      .post('/photos')
      .send(form([['photo', png()]]))
      .expect(400)
      .expect((res) =>
        expect(res.body).toMatchObject({ issues: [{ in: 'body', path: 'caption' }] }),
      );
  });

  test('a file over maxSize answers 413', async () => {
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'big.png');

    await request(app)
      .post('/photos')
      .send(
        form([
          ['photo', big],
          ['caption', 'too big'],
        ]),
      )
      .expect(413);
  });

  test('a JSON body is not multipart: 415', async () => {
    await request(app).post('/photos').send({ caption: 'no file' }).expect(415);
  });

  test('an album takes several files and an optional cover', async () => {
    const body = await request(app)
      .post('/photos/album')
      .send(
        form([
          ['photos', png('a.png')],
          ['photos', png('b.png')],
        ]),
      )
      .expect(201)
      .json<{ photos: { originalName: string }[]; cover: string | null }>();

    expect(body.photos.map((photo) => photo.originalName)).toEqual(['a.png', 'b.png']);
    expect(body.cover).toBeNull();
  });

  test('more than maxCount files answers 413', async () => {
    const entries = Array.from({ length: 6 }, (_, i): [string, File] => [
      'photos',
      png(`${i}.png`),
    ]);

    await request(app).post('/photos/album').send(form(entries)).expect(413);
  });

  test('unknown or malformed names', async () => {
    await request(app).get('/photos/nope.png').expect(404);
    await request(app).get('/photos/..%2Fsecret').expect(400);
  });
});

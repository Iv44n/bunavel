import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Application } from 'bunavel';
import { Storage } from 'bunavel/storage';
import { request } from 'bunavel/testing';
import { bearer, createTestApp, upload } from './helpers';

/*
 * The same app on a real S3-compatible service (TEST_S3_ENDPOINT, e.g. MinIO) and an existing
 * bucket (TEST_S3_BUCKET). Keys go under example_file_uploads/<random>/ and are deleted afterwards.
 */
const ENDPOINT = process.env.TEST_S3_ENDPOINT;
const PREFIX = `example_file_uploads/${crypto.randomUUID()}/`;
const ada = bearer('ada');

describe.skipIf(!ENDPOINT)('files on S3 (needs TEST_S3_ENDPOINT)', () => {
  let app: Application;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ app, close } = await createTestApp({
      keyPrefix: PREFIX,
      storage: {
        driver: 's3',
        s3: {
          endpoint: ENDPOINT,
          bucket: process.env.TEST_S3_BUCKET ?? 'bunavel-test',
          accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID,
          secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY,
          region: process.env.TEST_S3_REGION ?? 'us-east-1',
        },
      },
    }));
  });

  afterAll(async () => {
    if (!app) return;

    const disk = app.get(Storage).disk('files');
    const page = await disk.list({ prefix: PREFIX });

    for (const object of page.contents ?? []) await disk.delete(object.key);

    await close();
  });

  test('upload to the bucket, download, share a link and delete', async () => {
    const file = await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('report.csv', 'cat,age\nTom,3\n'))
      .expect(201)
      .json<{ id: string }>();
    const disk = app.get(Storage).disk('files');
    const key = `${PREFIX}files/${file.id}`;

    expect(await disk.text(key)).toBe('cat,age\nTom,3\n');
    await request(app)
      .get(`/files/${file.id}`)
      .set('authorization', ada)
      .expect(200, 'cat,age\nTom,3\n')
      .expect('x-content-type-options', 'nosniff');
    await request(app).get(`/files/${file.id}`).set('authorization', bearer('bob')).expect(404);

    const { url } = await request(app)
      .post(`/files/${file.id}/links`)
      .set('authorization', ada)
      .send({ expiresIn: 60 })
      .expect(201)
      .json<{ url: string }>();

    // A presigned URL of the bucket's: the bytes come from S3, not through the app.
    const res = await fetch(url);

    expect(url.startsWith(ENDPOINT!)).toBe(true);
    expect(res.headers.get('content-disposition')).toStartWith('attachment; filename="report.csv"');
    expect(await res.text()).toBe('cat,age\nTom,3\n');
    await request(app).delete(`/files/${file.id}`).set('authorization', ada).expect(204);
    expect(await disk.exists(key)).toBe(false);
  });
});

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from 'bunavel/storage';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

/*
 * Against a real S3-compatible service (TEST_S3_ENDPOINT, e.g. MinIO) and an existing bucket
 * (TEST_S3_BUCKET). Keys go under sample_41_file_storage/<random>/ and are deleted at the end.
 */
const ENDPOINT = process.env.TEST_S3_ENDPOINT;
const PREFIX = `sample_41_file_storage/${crypto.randomUUID()}/`;

describe.skipIf(!ENDPOINT)('files API, S3 disk (TEST_S3_ENDPOINT)', () => {
  let app: TestingModule;
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'sample-41-'));
    app = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          local: { root, url: '/downloads', secret: 'sample-41-test-secret-sample-41-test-secret' },
          keyPrefix: PREFIX,
          s3: {
            endpoint: ENDPOINT,
            bucket: process.env.TEST_S3_BUCKET ?? 'bunavel-test',
            accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID,
            secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY,
            region: process.env.TEST_S3_REGION ?? 'us-east-1',
          },
        }),
      ],
    }).compile();
    await app.init();
  });

  afterAll(async () => {
    if (app) {
      const s3 = app.get(Storage).disk('s3');
      const page = await s3.list({ prefix: PREFIX });

      for (const object of page.contents ?? []) await s3.delete(object.key);

      await app.close();
    }

    await rm(root, { recursive: true, force: true });
  });

  test('upload to S3, list and download through the app', async () => {
    await request(app)
      .put('/files/s3/report.csv')
      .set('content-type', 'text/csv')
      .send('cat,age\nTom,3\n')
      .expect(201, { disk: 's3', name: 'report.csv', size: 14 });
    await request(app)
      .get('/files/s3')
      .expect(200, [{ disk: 's3', name: 'report.csv', size: 14 }]);
    expect(await request(app).get('/files/s3/report.csv').expect(200).text()).toBe(
      'cat,age\nTom,3\n',
    );
  });

  test('copy a file from the local disk to S3', async () => {
    await request(app).put('/files/local/photo.txt').send('a photo').expect(201);
    await request(app)
      .post('/files/local/photo.txt/copy/s3')
      .expect(201, { disk: 's3', name: 'photo.txt', size: 7 });
    expect(await app.get(Storage).disk('s3').text(`${PREFIX}files/photo.txt`)).toBe('a photo');
  });

  test('a presigned URL downloads the file straight from S3', async () => {
    await request(app).put('/files/s3/signed.txt').send('signed').expect(201);
    const { url, expiresIn } = await request(app)
      .get('/files/s3/signed.txt/url?expiresIn=60')
      .expect(200)
      .json<{ url: string; expiresIn: number }>();

    expect(expiresIn).toBe(60);
    expect(url).toContain('X-Amz-Expires=60');
    expect(await (await fetch(url)).text()).toBe('signed');
  });

  test('a delete removes the object', async () => {
    await request(app).put('/files/s3/temp.txt').send('temp').expect(201);
    await request(app).delete('/files/s3/temp.txt').expect(204);
    await request(app).get('/files/s3/temp.txt').expect(404);
  });
});

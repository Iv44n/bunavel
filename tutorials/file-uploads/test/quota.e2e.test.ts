import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Application } from 'bunavel';
import { request } from 'bunavel/testing';
import type { Usage } from '../src/files/interfaces/stored-file.interface';
import { bearer, createTestApp, upload } from './helpers';

// Each test gets a fresh app with a 100-byte quota.
let app: Application;
let close: () => Promise<void>;
const ada = bearer('ada');

beforeEach(async () => {
  ({ app, close } = await createTestApp({ quotaBytes: 100 }));
});

afterEach(() => close());

const usage = () =>
  request(app).get('/files/usage').set('authorization', ada).expect(200).json<Usage>();

describe('per-user quotas', () => {
  test('an upload over the quota answers 413, and deleting frees the space', async () => {
    const first = await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('a.bin', 'x'.repeat(60)))
      .expect(201)
      .json<{ id: string }>();

    expect(await usage()).toEqual({ used: 60, quota: 100, remaining: 40 });
    await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('b.bin', 'x'.repeat(50)))
      .expect(413, {
        statusCode: 413,
        message: 'Quota exceeded: 60 of 100 bytes used, this file needs 50',
      });
    await request(app).delete(`/files/${first.id}`).set('authorization', ada).expect(204);
    await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('b.bin', 'x'.repeat(50)))
      .expect(201);
    expect(await usage()).toEqual({ used: 50, quota: 100, remaining: 50 });
  });

  test('quotas are per user', async () => {
    await request(app)
      .post('/files')
      .set('authorization', ada)
      .send(upload('a.bin', 'x'.repeat(100)))
      .expect(201);
    await request(app)
      .post('/files')
      .set('authorization', bearer('bob'))
      .send(upload('b.bin', 'x'.repeat(100)))
      .expect(201);
  });

  /*
   * Two app instances, each with its own connection to one database file, as two processes would
   * have. Six uploads start at once, alternating between them. This fails if the quota were
   * counted in memory per instance, or if anything awaited between the check and the insert.
   */
  test('parallel uploads through two instances never add up to more than the quota', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'file-uploads-db-'));
    const databasePath = join(dir, 'files.sqlite');
    const first = await createTestApp({ quotaBytes: 100, databasePath });
    const second = await createTestApp({ quotaBytes: 100, databasePath });

    try {
      const statuses = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          (i % 2 ? second : first).app
            .handle(
              new Request('http://localhost/files', {
                method: 'POST',
                headers: { authorization: ada },
                body: upload(`${i}.bin`, 'x'.repeat(40)),
              }),
            )
            .then((res) => res.status),
        ),
      );

      expect(statuses.filter((s) => s === 201)).toHaveLength(2);
      expect(statuses.filter((s) => s === 413)).toHaveLength(4);

      const { used } = await request(second.app)
        .get('/files/usage')
        .set('authorization', ada)
        .expect(200)
        .json<Usage>();

      expect(used).toBe(80);
    } finally {
      await first.close();
      await second.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

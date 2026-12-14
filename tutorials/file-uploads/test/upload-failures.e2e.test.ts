import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'bunavel/testing';
import { bearer, createTestApp, upload } from './helpers';

const ada = bearer('ada');

describe('upload limits and failures', () => {
  test('a file over 5 MB is refused with 413, even with quota to spare', async () => {
    const { app, close } = await createTestApp({ quotaBytes: 50 * 1024 * 1024 });

    try {
      const big = new Uint8Array(5 * 1024 * 1024 + 1);

      await request(app)
        .post('/files')
        .set('authorization', ada)
        .send(upload('big.bin', big))
        .expect(413);
      await request(app)
        .post('/files')
        .set('authorization', ada)
        .send(upload('ok.bin', big.subarray(1)))
        .expect(201);
    } finally {
      await close();
    }
  });

  test('a failed storage write gives the reserved quota back', async () => {
    // The disk's root is below a regular file, so creating its directory fails.
    const dir = await mkdtemp(join(tmpdir(), 'file-uploads-broken-'));

    await Bun.write(join(dir, 'not-a-directory'), '');

    const { app, close } = await createTestApp({
      quotaBytes: 100,
      storage: { driver: 'local', root: join(dir, 'not-a-directory', 'files') },
    });

    try {
      await request(app)
        .post('/files')
        .set('authorization', ada)
        .send(upload('a.bin', 'x'.repeat(60)))
        .expect(500);
      await request(app)
        .get('/files/usage')
        .set('authorization', ada)
        .expect(200, { used: 0, quota: 100, remaining: 100 });
      await request(app).get('/files').set('authorization', ada).expect(200, []);
    } finally {
      await close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('at startup, uploads cut off mid-write are swept; one that fails is kept for later', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'file-uploads-db-'));
    const databasePath = join(dir, 'files.sqlite');

    // First start creates the database. Then, what a crash leaves behind: records never marked
    // ready, one from two hours ago and one from a minute ago (perhaps another upload in flight).
    await (await createTestApp({ databasePath })).close();

    const db = new Database(databasePath, { strict: true });
    const insert = db.query(
      `INSERT INTO files (id, owner_id, name, type, size, storage_key, created_at)
       VALUES ($id, 'ada', $id, 'application/octet-stream', $size, $id, $createdAt)`,
    );

    insert.run({
      id: 'cut-off',
      size: 60,
      createdAt: new Date(Date.now() - 7_200_000).toISOString(),
    });
    insert.run({ id: 'recent', size: 10, createdAt: new Date(Date.now() - 60_000).toISOString() });
    // Its storage key can't be deleted (the disk refuses it): it must not stop the app starting.
    insert.run({
      id: '../undeletable',
      size: 5,
      createdAt: new Date(Date.now() - 7_200_000).toISOString(),
    });

    const { app, close } = await createTestApp({ databasePath, quotaBytes: 100 });

    try {
      await request(app)
        .get('/files/usage')
        .set('authorization', ada)
        .expect(200, { used: 15, quota: 100, remaining: 85 });
      expect(db.query('SELECT id FROM files ORDER BY id').all()).toEqual([
        { id: '../undeletable' },
        { id: 'recent' },
      ]);
    } finally {
      await close();
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDisk, StorageModule } from 'bunavel/storage';
import { Test } from 'bunavel/testing';
import { FilesModule } from '../src/files/files.module';
import { FilesService } from '../src/files/files.service';

describe('FilesService (unit)', () => {
  const roots: string[] = [];

  afterAll(async () => {
    for (const root of roots) await rm(root, { recursive: true, force: true });
  });

  test('list() follows continuation tokens past one page of 1000 keys', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sample-41-list-'));

    roots.push(root);
    const local = new LocalDisk({ root });

    await using app = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({ disks: { local }, default: 'local' }),
        FilesModule.forRoot({ keyPrefix: 'p/' }),
      ],
    }).compile();

    for (let i = 0; i < 1005; i++) await local.write(`p/files/${String(i).padStart(4, '0')}`, 'x');

    const files = await app.get(FilesService).list('local');

    expect(files).toHaveLength(1005);
    expect(files.at(-1)).toEqual({ disk: 'local', name: '1004', size: 1 });
  });

  test('presign() asks the disk to serve the file as an attachment', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sample-41-sign-'));

    roots.push(root);
    await using app = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({
          disks: { local: new LocalDisk({ root, url: '/dl', secret: 's'.repeat(32) }) },
          default: 'local',
        }),
        FilesModule.forRoot({ keyPrefix: 'p/' }),
      ],
    }).compile();

    const { url, expiresIn } = app.get(FilesService).presign('local', 'a.txt', 30);
    const query = new URL(url, 'http://localhost').searchParams;

    expect(url).toStartWith('/dl/p/files/a.txt?');
    expect(expiresIn).toBe(30);
    expect(query.get('disposition')).toBe('attachment; filename="a.txt"');
  });
});

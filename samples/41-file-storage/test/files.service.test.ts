import { describe, expect, test } from 'bun:test';
import { MemoryDisk, StorageModule } from 'bunavel/storage';
import { Test } from 'bunavel/testing';
import { FilesModule } from '../src/files/files.module';
import { FilesService } from '../src/files/files.service';

describe('FilesService (unit)', () => {
  test('list() follows continuation tokens past one page of 1000 keys', async () => {
    const memory = new MemoryDisk();

    await using app = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({ disks: { local: memory }, default: 'local' }),
        FilesModule.forRoot({ keyPrefix: 'p/' }),
      ],
    }).compile();

    for (let i = 0; i < 1005; i++) await memory.write(`p/files/${String(i).padStart(4, '0')}`, 'x');

    const files = await app.get(FilesService).list('local');

    expect(files).toHaveLength(1005);
    expect(files.at(-1)).toEqual({ disk: 'local', name: '1004', size: 1 });
  });
});

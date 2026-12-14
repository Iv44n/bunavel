import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDisk } from '../src/storage/local-disk';

let root: string;
let disk: LocalDisk;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'file-uploads-disk-'));
  disk = new LocalDisk(join(root, 'files'));
});

afterAll(() => rm(root, { recursive: true, force: true }));

describe('LocalDisk', () => {
  test('writes, reads, lists and deletes', async () => {
    expect(await disk.write('users/ada/1', 'hello')).toBe(5);
    expect(await disk.text('users/ada/1')).toBe('hello');
    expect(await new Response(disk.stream('users/ada/1')).text()).toBe('hello');
    expect((await disk.stat('users/ada/1')).size).toBe(5);
    expect((await disk.list('users/')).contents).toEqual([{ key: 'users/ada/1' }]);
    await disk.delete('users/ada/1');
    expect(await disk.exists('users/ada/1')).toBe(false);
  });

  test('a missing key rejects with NoSuchKey, as on S3', async () => {
    await expect(disk.text('nope')).rejects.toMatchObject({ code: 'NoSuchKey' });
  });

  test('keys that would leave the root are refused', async () => {
    await Bun.write(join(root, 'outside.txt'), 'secret');

    for (const key of ['../outside.txt', 'a/../../outside.txt', 'a//b', '.', 'a\\..\\b'])
      await expect(disk.write(key, 'x')).rejects.toThrow('invalid key');

    await expect(disk.text('../outside.txt')).rejects.toThrow('invalid key');
    expect(await Bun.file(join(root, 'outside.txt')).text()).toBe('secret');
  });
});

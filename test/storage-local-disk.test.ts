import { afterAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNoSuchKey, LocalDisk, Storage } from 'bunavel/storage';
import { STALE_TMP_MS } from '../packages/storage/src/storage.constants';
import { sweepStale } from '../packages/storage/src/utils/sweep-stale';
import { diskSuite } from './fixtures/storage-disk-suite';

const base = mkdtempSync(join(tmpdir(), 'bunavel-local-disk-'));
let n = 0;
/** A fresh root per test, all under `base` (removed afterwards). */
const freshRoot = () => join(base, `root-${n++}`);
const md5 = (s: string) => `"${new Bun.CryptoHasher('md5').update(s).digest('hex')}"`;

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('LocalDisk: the shared disk suite', () => {
  const disk = new LocalDisk({
    root: freshRoot(),
    url: 'http://localhost:3000/files',
    secret: 'x'.repeat(32),
  });

  diskSuite(() => disk, 'suite/', {
    // Absolute keys are refused on a file system, and a file name holds at most 255 bytes.
    leadingSlash: false,
    longKeys: false,
    presignExpiry: (url) => Math.ceil(Number(url.searchParams.get('expires')) - Date.now() / 1000),
  });
});

describe('LocalDisk: keys never leave the root', () => {
  const root = freshRoot();
  const outside = join(base, `outside-${n++}`);
  const disk = new LocalDisk({ root });

  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret.txt'), 'top secret');

  test.each([
    ['..', /"\." and "\.\." segments/],
    ['../x', /"\." and "\.\." segments/],
    ['a/../../x', /"\." and "\.\." segments/],
    ['/etc/passwd', /absolute paths/],
    ['C:x', /absolute paths/],
    ['a\0b', /NUL byte/],
    ['a\\b', /backslashes/],
    ['..\\x', /backslashes/],
    ['a//b', /empty segments/],
    ['.bunavel/meta/x', /reserved/],
    ['.Bunavel/meta/x', /reserved/],
    ['.BUNAVEL', /reserved/],
  ])('%p is refused by every operation', async (key, message) => {
    await expect(disk.write(key, 'x')).rejects.toThrow(message);
    await expect(disk.text(key)).rejects.toThrow(TypeError);
    await expect(disk.exists(key)).rejects.toThrow(TypeError);
    await expect(disk.stat(key)).rejects.toThrow(TypeError);
    await expect(disk.delete(key)).rejects.toThrow(TypeError);
    expect(() => disk.stream(key)).toThrow(TypeError);
    expect(() => disk.path(key)).toThrow(TypeError);
  });

  test('a symlinked file pointing outside is not read', async () => {
    await disk.write('keep.txt', 'x'); // creates the root
    symlinkSync(join(outside, 'secret.txt'), join(root, 'leak.txt'));

    await expect(disk.text('leak.txt')).rejects.toThrow(/outside the disk's root/);
    await expect(disk.stat('leak.txt')).rejects.toThrow(/outside the disk's root/);
    await expect(new Response(disk.stream('leak.txt')).text()).rejects.toThrow(/outside/);
    // Not listed either: listings never follow symlinks.
    expect((await disk.list()).contents?.map((c) => c.key)).toEqual(['keep.txt']);
  });

  test('a symlinked directory pointing outside is not written, read or deleted through', async () => {
    await disk.write('keep.txt', 'x');
    symlinkSync(outside, join(root, 'escape'));

    await expect(disk.write('escape/new.txt', 'x')).rejects.toThrow(/outside the disk's root/);
    await expect(disk.write('escape/deep/new.txt', 'x')).rejects.toThrow(/outside/);
    expect(existsSync(join(outside, 'new.txt'))).toBe(false);
    expect(existsSync(join(outside, 'deep'))).toBe(false);
    await expect(disk.text('escape/secret.txt')).rejects.toThrow(/outside/);
    await expect(disk.delete('escape/secret.txt')).rejects.toThrow(/outside/);
    expect(existsSync(join(outside, 'secret.txt'))).toBe(true);
  });

  test('a symlink that stays inside the root is followed', async () => {
    await disk.write('real/target.txt', 'inside');
    symlinkSync(join(root, 'real'), join(root, 'alias'));

    expect(await disk.text('alias/target.txt')).toBe('inside');
  });
});

describe('LocalDisk: files on disk', () => {
  test('writes are atomic: nothing is left in the temporary directory, and a failed write keeps the old file', async () => {
    const root = freshRoot();
    const disk = new LocalDisk({ root });

    await disk.write('doc.txt', 'old');
    expect(readdirSync(join(root, '.bunavel', 'tmp'))).toEqual([]);

    const failing = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('partial'));
        controller.error(new Error('client went away'));
      },
    });

    await expect(disk.write('doc.txt', new Response(failing))).rejects.toThrow();
    expect(await disk.text('doc.txt')).toBe('old');
    expect(readdirSync(join(root, '.bunavel', 'tmp'))).toEqual([]);
  });

  test('parent directories are created, and empty ones removed on delete', async () => {
    const root = freshRoot();
    const disk = new LocalDisk({ root });

    await disk.write('a/b/c/d.txt', 'deep');
    await disk.write('a/keep.txt', 'k');
    expect(existsSync(join(root, 'a', 'b', 'c', 'd.txt'))).toBe(true);
    await disk.delete('a/b/c/d.txt');
    expect(existsSync(join(root, 'a', 'b'))).toBe(false);
    expect(existsSync(join(root, 'a', 'keep.txt'))).toBe(true);
    // A key can now be written where the directory was.
    await disk.write('a/b', 'file now');
    expect(await disk.text('a/b')).toBe('file now');
  });

  test('a delete pruning empty directories does not break a concurrent write into them', async () => {
    const disk = new LocalDisk({ root: freshRoot() });

    for (let i = 0; i < 100; i++) {
      await disk.write(`u/${i}/old`, 'old');
      await Promise.all([disk.delete(`u/${i}/old`), disk.write(`u/${i}/new`, 'new')]);
      expect(await disk.text(`u/${i}/new`)).toBe('new');
      expect(await disk.exists(`u/${i}/old`)).toBe(false);
    }
  });

  test('concurrent writes of one key keep the file and its metadata together', async () => {
    const disk = new LocalDisk({ root: freshRoot() });
    const bodies = Array.from({ length: 20 }, (_, i) => 'x'.repeat(i + 1));

    await Promise.all(
      bodies.map((b, i) => disk.write('same', b, { type: i % 2 ? 'text/csv' : 'image/png' })),
    );
    const stat = await disk.stat('same');
    const text = await disk.text('same');

    // The last write wins whole: its content, its recorded ETag and type.
    expect(text).toBe(bodies.at(-1)!);
    expect(stat.etag).toBe(md5(text));
    expect(stat.type).toStartWith('text/csv');
  });

  test('a failed write leaves no metadata behind', async () => {
    const root = freshRoot();
    const disk = new LocalDisk({ root });

    await disk.write('d/x', 'x');
    await expect(disk.write('d', 'x', { type: 'text/csv' })).rejects.toThrow(
      /directory of other keys/,
    );
    const metaFiles = (dir: string): string[] =>
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name);

    expect(metaFiles(join(root, '.bunavel', 'meta'))).toHaveLength(1); // d/x's only
  });

  test('temporary files older than an hour are removed when a disk starts', async () => {
    const root = freshRoot();
    const tmp = join(root, '.bunavel', 'tmp');

    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, 'fresh'), 'in progress');
    await new LocalDisk({ root }).exists('x');
    expect(readdirSync(tmp)).toEqual(['fresh']);
    // ctime can't be set back, so the sweep is run with a clock two hours ahead.
    await sweepStale(tmp, STALE_TMP_MS, Date.now() + 2 * 3600_000);
    expect(readdirSync(tmp)).toEqual([]);
  });

  test('a temporary file keeps its age from ctime, not a copied mtime', async () => {
    const tmp = join(freshRoot(), 'tmp');

    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, 'copy'), 'copied from an old file');
    const old = new Date(Date.now() - 2 * 3600_000);

    utimesSync(join(tmp, 'copy'), old, old);
    await sweepStale(tmp, STALE_TMP_MS);
    expect(readdirSync(tmp)).toEqual(['copy']);
  });

  test('a write and a delete of one key run in call order', async () => {
    const disk = new LocalDisk({ root: freshRoot() });
    const write = disk.write('k', 'v');
    const del = disk.delete('k');

    await Promise.all([write, del]);
    expect(await disk.exists('k')).toBe(false);
  });

  test('a segment longer than a file name: reads find nothing, writes say why', async () => {
    const disk = new LocalDisk({ root: freshRoot() });
    const long = 'a'.repeat(300);

    expect(await disk.exists(long)).toBe(false);
    expect(await disk.exists(`${long}/x`)).toBe(false);
    expect(isNoSuchKey(await disk.text(long).catch((e: unknown) => e))).toBe(true);
    await disk.delete(long);
    await expect(disk.write(long, 'x')).rejects.toThrow(
      /LocalDisk: cannot write .* too long for a file name/,
    );
    await expect(disk.write(`${long}/x`, 'x')).rejects.toThrow(/too long for a file name/);
  });

  test('a key cannot be both a file and a directory', async () => {
    const disk = new LocalDisk({ root: freshRoot() });

    await disk.write('f', 'x');
    await expect(disk.write('f/g', 'x')).rejects.toThrow(/cannot also be a directory/);
    await disk.write('d/x', 'x');
    await expect(disk.write('d', 'x')).rejects.toThrow(/directory of other keys/);
    // A directory is not an object: reads say NoSuchKey, exists() is false, delete() succeeds.
    expect(await disk.exists('d')).toBe(false);
    expect(isNoSuchKey(await disk.text('d').catch((e: unknown) => e))).toBe(true);
    await disk.delete('d');
    expect(await disk.text('d/x')).toBe('x');
  });

  test('stat records the content type and MD5 ETag, across instances', async () => {
    const root = freshRoot();

    await new LocalDisk({ root }).write('data.bin', '{"a":1}', { type: 'application/json' });
    const stat = await new LocalDisk({ root }).stat('data.bin');

    expect(stat.type).toBe('application/json;charset=utf-8');
    expect(stat.etag).toBe(md5('{"a":1}'));
    expect(stat.size).toBe(7);
  });

  test('a file changed outside the disk gets a fresh ETag and the type from its key', async () => {
    const root = freshRoot();
    const disk = new LocalDisk({ root });

    await disk.write('page.bin', 'one', { type: 'text/html' });
    writeFileSync(join(root, 'page.bin'), 'changed');
    utimesSync(join(root, 'page.bin'), new Date(2020, 0, 1), new Date(2020, 0, 1));
    const stat = await disk.stat('page.bin');

    expect(stat.etag).toBe(md5('changed'));
    expect(stat.type).toBe('application/octet-stream');
    expect(stat.lastModified).toEqual(new Date(2020, 0, 1));
    // list() reports only a recorded ETag (it would otherwise read every file).
    expect((await disk.list()).contents?.[0]?.eTag).toBeUndefined();
  });

  test('a file put in the root by hand is a key like any other', async () => {
    const root = freshRoot();
    const disk = new LocalDisk({ root });

    mkdirSync(join(root, 'hand'), { recursive: true });
    writeFileSync(join(root, 'hand', 'made.txt'), 'hi');
    expect(await disk.text('hand/made.txt')).toBe('hi');
    expect((await disk.stat('hand/made.txt')).type).toStartWith('text/plain');
  });

  test('list orders keys by UTF-8 bytes across directories, and hides the internal directory', async () => {
    const disk = new LocalDisk({ root: freshRoot(), name: 'files' });

    for (const key of ['a/x', 'a-b', 'a0', '\u{1F600}', '～', 'b']) await disk.write(key, 'x');

    const page = await disk.list();

    expect(page.name).toBe('files');
    expect(page.contents?.map((c) => c.key)).toEqual(['a-b', 'a/x', 'a0', 'b', '～', '\u{1F600}']);
    expect(page.contents?.[0]).toMatchObject({ size: 1, eTag: md5('x'), storageClass: 'STANDARD' });
  });

  test('delimiter paging resumes past a common prefix, and startAfter skips whole directories', async () => {
    const disk = new LocalDisk({ root: freshRoot() });

    for (const key of ['a/1', 'a/2', 'b/1', 'b/2/3', 'c']) await disk.write(key, 'x');

    const seen: string[] = [];
    let token: string | undefined;

    do {
      const page = await disk.list({ delimiter: '/', maxKeys: 1, continuationToken: token });

      seen.push(
        ...(page.contents ?? []).map((c) => c.key),
        ...(page.commonPrefixes ?? []).map((p) => p.prefix),
      );
      token = page.nextContinuationToken;
    } while (token);

    expect(seen).toEqual(['a/', 'b/', 'c']);
    expect((await disk.list({ startAfter: 'a/2' })).contents?.map((c) => c.key)).toEqual([
      'b/1',
      'b/2/3',
      'c',
    ]);
    expect((await disk.list({ prefix: 'b/', maxKeys: 0 })).isTruncated).toBe(false);
    await expect(disk.list({ continuationToken: 'nope' })).rejects.toThrow(
      /invalid continuationToken/,
    );
  });

  test('a missing root lists nothing and reads say NoSuchKey', async () => {
    const disk = new LocalDisk({ root: freshRoot() });

    expect((await disk.list()).keyCount).toBe(0);
    expect(await disk.exists('x')).toBe(false);
    await disk.delete('x');
    const error = await new Response(disk.stream('x')).text().catch((e: unknown) => e);

    expect(isNoSuchKey(error)).toBe(true);
  });

  test('is accepted as a disk by Storage', async () => {
    const disk = new LocalDisk({ root: freshRoot() });
    const storage = new Storage({ disks: { local: disk } });

    await storage.write('via-storage.txt', 'ok');
    expect(await disk.text('via-storage.txt')).toBe('ok');
    expect(() => storage.file('x')).toThrow(/not an S3Disk/);
  });

  test('options are checked', () => {
    expect(() => new LocalDisk({ root: '' })).toThrow(/`root` is required/);
    expect(() => new LocalDisk({ root: 'x', url: '/files' })).toThrow(/go together/);
    expect(() => new LocalDisk({ root: 'x', url: '/files', secret: 'short' })).toThrow(
      /at least 32/,
    );
    expect(() => new LocalDisk({ root: 'x', url: '/', secret: 'x'.repeat(32) })).toThrow(
      /needs a path/,
    );
  });
});

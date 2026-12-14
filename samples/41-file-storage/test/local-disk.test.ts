import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalDisk } from '../src/storage/local-disk';

describe('LocalDisk (unit)', () => {
  const roots: string[] = [];

  async function disk() {
    const root = await mkdtemp(join(tmpdir(), 'sample-41-disk-'));

    roots.push(root);

    return new LocalDisk(root);
  }

  afterAll(async () => {
    for (const root of roots) await rm(root, { recursive: true, force: true });
  });

  test('missing keys reject with code NoSuchKey, as on S3', async () => {
    const local = await disk();

    expect(await local.exists('nope.txt')).toBe(false);
    await expect(local.text('nope.txt')).rejects.toMatchObject({ code: 'NoSuchKey' });
    await expect(new Response(local.stream('nope.txt')).text()).rejects.toMatchObject({
      code: 'NoSuchKey',
    });
  });

  test('stat reports size, type and an etag without reading the file', async () => {
    const local = await disk();

    await local.write('a/b.json', '{"a":1}');
    const stat = await local.stat('a/b.json');

    expect(stat.size).toBe(7);
    expect(stat.type).toStartWith('application/json');
    expect(stat.etag).toMatch(/^"7-[0-9a-f]+"$/);
    expect(await local.json('a/b.json')).toEqual({ a: 1 });
  });

  test('list pages with continuation tokens, in UTF-8 order', async () => {
    const local = await disk();

    for (const name of ['c', 'a', 'b']) await local.write(`files/${name}.txt`, name);

    await local.write('other/x.txt', 'x');
    const first = await local.list({ prefix: 'files/', maxKeys: 2 });

    expect(first.contents?.map((o) => o.key)).toEqual(['files/a.txt', 'files/b.txt']);
    expect(first.isTruncated).toBe(true);
    const rest = await local.list({
      prefix: 'files/',
      continuationToken: first.nextContinuationToken,
    });

    expect(rest.contents?.map((o) => o.key)).toEqual(['files/c.txt']);
    expect(rest.isTruncated).toBe(false);
    expect(rest.nextContinuationToken).toBeUndefined();
    const after = await local.list({ prefix: 'files/', startAfter: 'files/b.txt' });

    expect(after.contents?.map((o) => o.key)).toEqual(['files/c.txt']);
    // maxKeys is clamped to 0..1000.
    expect((await local.list({ maxKeys: 5000 })).maxKeys).toBe(1000);
  });

  test('a delimiter groups deeper keys into common prefixes', async () => {
    const local = await disk();

    for (const key of ['top.txt', 'a/1.txt', 'a/2.txt', 'b/c/3.txt']) await local.write(key, key);

    const page = await local.list({ delimiter: '/' });

    expect(page.contents?.map((o) => o.key)).toEqual(['top.txt']);
    expect(page.commonPrefixes).toEqual([{ prefix: 'a/' }, { prefix: 'b/' }]);
    const first = await local.list({ delimiter: '/', maxKeys: 1 });
    const second = await local.list({
      delimiter: '/',
      maxKeys: 1,
      continuationToken: first.nextContinuationToken,
    });

    expect(first.commonPrefixes).toEqual([{ prefix: 'a/' }]);
    expect(second.commonPrefixes).toEqual([{ prefix: 'b/' }]);
  });

  test('backslashes and leading slashes are normalized as on S3', async () => {
    const local = await disk();

    await local.write('\\docs\\a.txt', 'a');
    await local.write('/lead.txt', 'b');
    expect(await local.text('docs/a.txt')).toBe('a');
    expect(await local.text('lead.txt')).toBe('b');
    expect((await local.list()).contents?.map((o) => o.key)).toEqual(['docs/a.txt', 'lead.txt']);
  });

  test('keys cannot leave the root', async () => {
    const local = await disk();

    await expect(local.write('../escape.txt', 'x')).rejects.toThrow(/invalid key/);
    await expect(local.write('a\\..\\..\\b', 'x')).rejects.toThrow(/invalid key/);
    expect(() => local.stream('a/../../b')).toThrow(/invalid key/);
    // a//b would be the same file as a/b, but another object on S3.
    await expect(local.write('a//b.txt', 'x')).rejects.toThrow(/empty segments/);
  });

  test('streams are pulled chunk by chunk and can be cancelled', async () => {
    const local = await disk();

    await local.write('big.bin', new Uint8Array(4 * 1024 * 1024));
    const reader = local.stream('big.bin').getReader();
    const { value } = await reader.read();

    expect(value!.byteLength).toBeGreaterThan(0);
    expect(value!.byteLength).toBeLessThan(4 * 1024 * 1024);
    await reader.cancel();
  });
});

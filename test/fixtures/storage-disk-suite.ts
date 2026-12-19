import { expect, test } from 'bun:test';
import type { Disk } from 'bunavel/storage';

/** What a disk does differently from S3, which the suite then checks its own way. */
export interface DiskSuiteOptions {
  /** A leading `/` is dropped from keys and prefixes, as Bun's client does. Default true. */
  leadingSlash?: boolean;
  /** Keys longer than a file name may be (255 bytes) work. Default true. */
  longKeys?: boolean;
  /** The expiry a presigned URL carries, in seconds; by default its X-Amz-Expires. */
  presignExpiry?: (url: URL) => number;
}

/** The same behaviour checks against any Disk, so the other disks are held to S3's semantics. */
export function diskSuite(make: () => Disk, root: string, options: DiskSuiteOptions = {}) {
  const {
    leadingSlash = true,
    longKeys = true,
    presignExpiry = (url) => Number(url.searchParams.get('X-Amz-Expires')),
  } = options;

  const k = (key: string) => `${root}${key}`;

  test('write then read back as text, json, bytes and stream', async () => {
    const disk = make();

    expect(await disk.write(k('hello.txt'), 'hello')).toBe(5);
    expect(await disk.text(k('hello.txt'))).toBe('hello');
    expect(await disk.bytes(k('hello.txt'))).toEqual(new TextEncoder().encode('hello'));
    expect(await new Response(disk.stream(k('hello.txt'))).text()).toBe('hello');

    await disk.write(k('data.json'), JSON.stringify({ id: 1, tags: ['a'] }), {
      type: 'application/json',
    });
    expect(await disk.json<{ id: number; tags: string[] }>(k('data.json'))).toEqual({
      id: 1,
      tags: ['a'],
    });

    await disk.write(k('blob.bin'), new Blob([new Uint8Array([1, 2, 3])]));
    expect(await disk.bytes(k('blob.bin'))).toEqual(new Uint8Array([1, 2, 3]));
    await disk.write(k('resp.txt'), new Response('from a response'));
    expect(await disk.text(k('resp.txt'))).toBe('from a response');
  });

  test('exists, stat and delete', async () => {
    const disk = make();

    await disk.write(k('stat.json'), '{"a":1}', { type: 'application/json' });
    expect(await disk.exists(k('stat.json'))).toBe(true);
    const stat = await disk.stat(k('stat.json'));

    expect(stat.size).toBe(7);
    expect(stat.type).toStartWith('application/json');
    expect(stat.etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(stat.lastModified).toBeInstanceOf(Date);

    await disk.delete(k('stat.json'));
    expect(await disk.exists(k('stat.json'))).toBe(false);
    // Deleting a missing key succeeds, as on S3.
    await disk.delete(k('stat.json'));
  });

  test('missing keys reject with code NoSuchKey', async () => {
    const disk = make();

    for (const read of [
      () => disk.text(k('missing')),
      () => disk.bytes(k('missing')),
      () => disk.stat(k('missing')),
    ]) {
      const error = (await read().catch((e: unknown) => e)) as { code?: string };

      expect(error.code).toBe('NoSuchKey');
    }
  });

  test('list by prefix, with delimiter and pagination', async () => {
    const disk = make();

    for (const key of ['list/a.txt', 'list/b.txt', 'list/sub/c.txt', 'list/sub/d.txt', 'other.txt'])
      await disk.write(k(key), 'x');

    const all = await disk.list(k('list/'));

    expect(all.contents?.map((c) => c.key)).toEqual(
      ['list/a.txt', 'list/b.txt', 'list/sub/c.txt', 'list/sub/d.txt'].map(k),
    );
    expect(all.contents?.[0]?.size).toBe(1);

    const tree = await disk.list({ prefix: k('list/'), delimiter: '/' });

    expect(tree.contents?.map((c) => c.key)).toEqual([k('list/a.txt'), k('list/b.txt')]);
    expect(tree.commonPrefixes).toEqual([{ prefix: k('list/sub/') }]);

    const page1 = await disk.list({ prefix: k('list/'), maxKeys: 3 });

    expect(page1.isTruncated).toBe(true);
    expect(page1.contents).toHaveLength(3);
    const page2 = await disk.list({
      prefix: k('list/'),
      maxKeys: 3,
      continuationToken: page1.nextContinuationToken,
    });

    expect(page2.isTruncated).toBe(false);
    expect(page2.contents?.map((c) => c.key)).toEqual([k('list/sub/d.txt')]);
  });

  test('without an explicit type, the content type comes from the key extension, as Bun sends it', async () => {
    const disk = make();

    await disk.write(k('types/str.json'), '{}');
    await disk.write(k('types/noext'), 'x');
    await disk.write(k('types/x.png'), new Uint8Array([1]));
    await disk.write(k('types/blob.txt'), new Blob(['x'], { type: 'image/png' }));
    expect((await disk.stat(k('types/str.json'))).type).toStartWith('application/json');
    expect((await disk.stat(k('types/noext'))).type).toBe('application/octet-stream');
    expect((await disk.stat(k('types/x.png'))).type).toBe('image/png');
    expect((await disk.stat(k('types/blob.txt'))).type).toStartWith('text/plain');
  });

  test('trailing slashes are dropped from keys, as Bun did before 1.5', async () => {
    const disk = make();

    await disk.write(k('trail/x/'), 'x');
    expect(await disk.text(k('trail/x'))).toBe('x');
    expect((await disk.list(k('trail/'))).contents?.map((c) => c.key)).toEqual([k('trail/x')]);
  });

  test.skipIf(!leadingSlash)(
    'list prefixes get the same leading-slash handling as keys',
    async () => {
      const disk = make();

      await disk.write(`/${k('slash/a.txt')}`, 'x');
      expect((await disk.list(`/${k('slash/')}`)).contents?.map((c) => c.key)).toEqual([
        k('slash/a.txt'),
      ]);
    },
  );

  test('an explicit type is stored the way Bun sends it', async () => {
    const disk = make();

    await disk.write(k('typed.bin'), 'x', { type: 'application/json' });
    expect((await disk.stat(k('typed.bin'))).type).toBe('application/json;charset=utf-8');
    // An empty type is no type: from the key, as without one.
    await disk.write(k('empty-type.png'), 'x', { type: '' });
    expect((await disk.stat(k('empty-type.png'))).type).toBe('image/png');
    // A long key with a type.
    const long = k(`${'a'.repeat(longKeys ? 900 : 200)}.bin`);

    await disk.write(long, 'x', { type: 'text/plain' });
    expect((await disk.stat(long)).type).toBe('text/plain;charset=utf-8');
  });

  test('an empty listing has no contents array', async () => {
    const page = await make().list(k('nothing-here/'));

    expect(page.contents).toBeUndefined();
    expect(page.keyCount).toBe(0);
  });

  test('keys are normalized like Bun does, and unsafe keys are rejected', async () => {
    const disk = make();

    if (root === '' && leadingSlash) {
      await disk.write('/lead.txt', 'lead');
      expect(await disk.text('lead.txt')).toBe('lead');
    }

    for (const bad of [
      '',
      '/',
      '../x',
      `${k('a')}/../b`,
      './x',
      's3://other/k',
      '/s3://other/k',
      's3:\\\\other\\k',
      'https://private/x',
      'x://private/x',
    ]) {
      await expect(disk.write(bad, 'x')).rejects.toThrow(TypeError);
      expect(() => disk.presign(bad)).toThrow(TypeError);
      expect(() => disk.stream(bad)).toThrow(TypeError);
    }
  });

  test('presign returns a URL carrying the expiry', () => {
    const url = new URL(make().presign(k('hello.txt'), { expiresIn: 60 }));

    expect(presignExpiry(url)).toBe(60);
  });
}

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel, Module } from 'bunavel';
import { LocalDisk, MemoryDisk, StorageModule, type Disk } from 'bunavel/storage';
import { listenLocal } from './fixtures/listen';

const base = mkdtempSync(join(tmpdir(), 'bunavel-local-presign-'));
const secret = 's'.repeat(40);
let n = 0;
const freshRoot = () => join(base, `root-${n++}`);

afterAll(() => rmSync(base, { recursive: true, force: true }));

/** An app with StorageModule over `disks`. */
async function appWith(disks: Record<string, Disk>, defaultDisk?: string) {
  @Module({ imports: [StorageModule.forRoot({ disks, default: defaultDisk })] })
  class M {}

  return Bunavel.create(M);
}

/** The path and query of a signed URL, for `app.handle()`. */
const local = (url: string) => {
  const u = new URL(url);

  return u.pathname + u.search;
};

describe('LocalDisk.presign()', () => {
  test('signs GET and HEAD URLs under `url`, with the key encoded per segment', () => {
    const disk = new LocalDisk({
      root: freshRoot(),
      url: 'https://app.example.com/files/',
      secret,
    });
    const url = new URL(disk.presign('photos/a b#1.png', { expiresIn: 60 }));

    expect(url.origin).toBe('https://app.example.com');
    expect(url.pathname).toBe('/files/photos/a%20b%231.png');
    expect(url.searchParams.get('signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(disk.presign('x', { method: 'HEAD' })).toStartWith('https://app.example.com/files/x?');
    // A path `url` gives same-origin links.
    expect(new LocalDisk({ root: freshRoot(), url: '/dl', secret }).presign('x')).toStartWith(
      '/dl/x?expires=',
    );
  });

  test('throws a clear error without `url` and `secret`, for write methods and bad expiries', () => {
    const plain = new LocalDisk({ root: freshRoot() });
    const signing = new LocalDisk({ root: freshRoot(), url: '/files', secret });

    expect(() => plain.presign('x')).toThrow(/does not sign URLs; configure `url` and `secret`/);
    expect(() => signing.presign('x', { method: 'PUT' })).toThrow(/only GET and HEAD/);
    expect(() => signing.presign('x', { expiresIn: 0 })).toThrow(/positive number/);
    expect(() => signing.presign('../x')).toThrow(TypeError);
    expect(() => signing.presign('x', { expiresIn: Number.MAX_SAFE_INTEGER })).toThrow(/too large/);
  });

  test('refuses a type or contentDisposition that is not a valid header value', () => {
    const disk = new LocalDisk({ root: freshRoot(), url: '/files', secret });

    for (const contentDisposition of [
      'attachment; filename="r\u00e9sum\u00e9 \u2713.pdf"',
      'inline\r\nx: y',
    ])
      expect(() => disk.presign('x', { contentDisposition })).toThrow(/filename\*=UTF-8''/);

    expect(() => disk.presign('x', { type: 'text/html\nx: y' })).toThrow(
      /`type` is not a valid header value/,
    );
    // Latin-1 is fine.
    expect(
      disk.presign('x', { contentDisposition: 'attachment; filename="caf\u00e9.pdf"' }),
    ).toContain('disposition=');
  });

  test('a protocol-relative `url` is refused', () => {
    expect(
      () => new LocalDisk({ root: freshRoot(), url: '//cdn.example.com/files', secret }),
    ).toThrow(/protocol-relative/);
  });
});

describe('Signed URLs served by StorageModule', () => {
  test('serves the file with its type and ETag; HEAD, 304, Range, 416', async () => {
    const disk = new LocalDisk({ root: freshRoot(), url: 'http://localhost/files', secret });
    const app = await appWith({ local: disk });

    await disk.write('docs/report.txt', '0123456789');
    const url = local(disk.presign('docs/report.txt'));
    const res = await app.handle(url);
    const etag = res.headers.get('etag')!;

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('0123456789');
    expect(res.headers.get('content-type')).toStartWith('text/plain');
    expect(res.headers.get('cache-control')).toBe('private, max-age=0');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(etag).toBe((await disk.stat('docs/report.txt')).etag);
    expect((await app.handle(url, { method: 'HEAD' })).status).toBe(200);
    expect((await app.handle(url, { headers: { 'if-none-match': etag } })).status).toBe(304);

    const part = await app.handle(url, { headers: { range: 'bytes=2-4' } });

    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(await part.text()).toBe('234');

    const resumed = await app.handle(url, { headers: { range: 'bytes=8-', 'if-range': etag } });

    expect(await resumed.text()).toBe('89');
    // A stale If-Range sends the whole file.
    expect(
      (await app.handle(url, { headers: { range: 'bytes=8-', 'if-range': '"old"' } })).status,
    ).toBe(200);

    const beyond = await app.handle(url, { headers: { range: 'bytes=50-' } });

    expect(beyond.status).toBe(416);
    expect(beyond.headers.get('content-range')).toBe('bytes */10');
    await app.close();
  });

  test('Range over a real server: Bun sends the slice as given', async () => {
    const disk = new LocalDisk({ root: freshRoot(), url: '/files', secret });
    const app = await appWith({ local: disk });

    await disk.write(
      'big.bin',
      new Uint8Array(100_000).map((_, i) => i % 251),
    );
    const server = await listenLocal(app);

    try {
      const res = await fetch(new URL(disk.presign('big.bin'), server.url), {
        headers: { range: 'bytes=1000-1009' },
      });

      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe('bytes 1000-1009/100000');
      expect([...(await res.bytes())]).toEqual(
        Array.from({ length: 10 }, (_, i) => (1000 + i) % 251),
      );
    } finally {
      await app.close();
    }
  });

  test('refuses tampered, expired and foreign URLs; 404 for a missing file; 405 for writes', async () => {
    const disk = new LocalDisk({ root: freshRoot(), url: '/files', secret });
    const app = await appWith({ local: disk });

    await disk.write('a.txt', 'a');
    await disk.write('b.txt', 'b');
    const signed = new URL(disk.presign('a.txt'), 'http://localhost');
    const tampered = `/files/b.txt${signed.search}`;

    expect((await app.handle(tampered)).status).toBe(403);
    signed.searchParams.set('expires', String(Number(signed.searchParams.get('expires')) + 1));
    expect((await app.handle(signed.pathname + signed.search)).status).toBe(403);
    expect((await app.handle('/files/a.txt')).status).toBe(403);

    // Signed correctly, but already expired.
    const expires = Math.floor(Date.now() / 1000) - 1;
    const signature = new Bun.CryptoHasher('sha256', secret)
      .update(JSON.stringify(['/files', 'a.txt', expires, '', '']))
      .digest('hex');
    const expired = await app.handle(`/files/a.txt?expires=${expires}&signature=${signature}`);

    expect(expired.status).toBe(403);
    expect(await expired.text()).toMatch(/expired/);

    await disk.delete('b.txt');
    expect((await app.handle(disk.presign('b.txt'))).status).toBe(404);
    expect((await app.handle('/files/..%2Fsecret')).status).toBe(404);
    expect((await app.handle(disk.presign('a.txt'), { method: 'PUT', body: 'x' })).status).toBe(
      405,
    );
    await app.close();
  });

  test('a URL is bound to its disk: the same secret on another path does not verify', async () => {
    const pub = new LocalDisk({ root: freshRoot(), url: '/files/public', secret });
    const priv = new LocalDisk({ root: freshRoot(), url: '/files/private', secret });

    await priv.write('x.txt', 'private');
    const signed = new URL(pub.presign('x.txt'), 'http://localhost');
    const moved = `http://localhost/files/private/x.txt${signed.search}`;

    expect((await priv.serve(new Request(moved))).status).toBe(403);
    // And StorageModule refuses two disks with one secret at boot.
    await expect((await appWith({ pub, priv }, 'pub')).init()).rejects.toThrow(/same `secret`/);
  });

  test('an empty type or disposition added to a signed URL is refused; responses are nosniff', async () => {
    const disk = new LocalDisk({ root: freshRoot(), url: '/files', secret });
    const app = await appWith({ local: disk });

    await disk.write('page.html', '<p>hi</p>');
    const url = disk.presign('page.html');
    const ok = await app.handle(url);

    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('content-type')).toStartWith('text/html');
    expect((await app.handle(`${url}&type=`)).status).toBe(403);
    expect((await app.handle(`${url}&disposition=`)).status).toBe(403);
    // `expires` must be plain digits.
    const signed = new URL(url, 'http://localhost');

    signed.searchParams.set('expires', `${signed.searchParams.get('expires')}.0`);
    expect((await app.handle(signed.pathname + signed.search)).status).toBe(403);
    await app.close();
  });

  test('type and contentDisposition are signed and override the response headers', async () => {
    const disk = new LocalDisk({ root: freshRoot(), url: '/files', secret });
    const app = await appWith({ local: disk });

    await disk.write('r.bin', 'x');
    const url = disk.presign('r.bin', {
      type: 'text/csv',
      contentDisposition: 'attachment; filename="r.csv"',
    });
    const res = await app.handle(url);

    expect(res.headers.get('content-type')).toBe('text/csv');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="r.csv"');
    expect((await app.handle(url.replace('text%2Fcsv', 'text%2Fhtml'))).status).toBe(403);
    await app.close();
  });

  test('several disks are served under the path their URLs share', async () => {
    const a = new LocalDisk({ root: freshRoot(), url: '/files/a', secret });
    const b = new LocalDisk({ root: freshRoot(), url: '/files/b', secret: 't'.repeat(32) });
    const app = await appWith({ a, b, mem: new MemoryDisk() }, 'a');

    await a.write('k', 'from a');
    await b.write('k', 'from b');
    expect(await (await app.handle(a.presign('k'))).text()).toBe('from a');
    expect(await (await app.handle(b.presign('k'))).text()).toBe('from b');
    expect((await app.handle('/files/c/k')).status).toBe(404);
    await app.close();
  });

  test('URL paths with no common segment, or nested ones, fail at boot', async () => {
    const at = (url: string) =>
      new LocalDisk({ root: freshRoot(), url, secret: url.padEnd(40, '!') });

    const boot = async (disks: Record<string, Disk>) => (await appWith(disks, 'a')).init();

    await expect(boot({ a: at('/a'), b: at('/b') })).rejects.toThrow(/common first segment/);
    await expect(boot({ a: at('/f'), b: at('/f/b') })).rejects.toThrow(/overlapping paths/);
  });

  test('no route is mounted when no disk signs URLs', async () => {
    const app = await appWith({ local: new LocalDisk({ root: freshRoot() }) });

    expect((await app.handle('/files/x')).status).toBe(404);
    await app.close();
  });

  test('forRootAsync serves a LocalDisk built by the factory', async () => {
    const disk = new LocalDisk({ root: freshRoot(), url: '/async', secret });

    @Module({
      imports: [
        StorageModule.forRootAsync({ useFactory: async () => ({ disks: { local: disk } }) }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    await disk.write('x.txt', 'async');
    expect(await (await app.handle(disk.presign('x.txt'))).text()).toBe('async');
    await app.close();
  });
});

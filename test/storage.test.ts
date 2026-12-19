import { describe, expect, test, afterAll } from 'bun:test';
import { S3Client } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  NotFoundException,
  Test,
  inject,
  type Ctx,
} from 'bunavel';
import { MemoryDisk, S3Disk, Storage, StorageModule } from 'bunavel/storage';
import { diskSuite } from './fixtures/storage-disk-suite';

/*
 * The S3 round-trip suite runs only when TEST_S3_ENDPOINT is set. Against MinIO:
 *
 *   docker run -p 9000:9000 -e MINIO_ROOT_USER=minioadmin -e MINIO_ROOT_PASSWORD=minioadmin minio/minio server /data
 *   # create the bucket once (MinIO console on :9001 with `--console-address :9001`, or `mc mb local/bunavel-test`)
 *   TEST_S3_ENDPOINT=http://127.0.0.1:9000 TEST_S3_BUCKET=bunavel-test \
 *   TEST_S3_ACCESS_KEY_ID=minioadmin TEST_S3_SECRET_ACCESS_KEY=minioadmin bun test test/storage.test.ts
 *
 * TEST_S3_REGION defaults to us-east-1. Keys are written under a unique prefix and deleted afterwards.
 */
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT;

if (process.env.TEST_REQUIRE_SERVICES && !S3_ENDPOINT)
  throw new Error('TEST_S3_ENDPOINT is required when TEST_REQUIRE_SERVICES is set');

const s3Options = {
  endpoint: S3_ENDPOINT,
  bucket: process.env.TEST_S3_BUCKET ?? 'bunavel-test',
  accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID,
  secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY,
  region: process.env.TEST_S3_REGION ?? 'us-east-1',
};

describe('MemoryDisk', () => {
  const disk = new MemoryDisk();

  diskSuite(() => disk, '');

  test('clear() empties the disk; presign encodes the method', async () => {
    const d = new MemoryDisk('bucket');

    await d.write('a b/c.txt', 'x');
    expect(d.size).toBe(1);
    expect(d.presign('a b/c.txt', { method: 'PUT' })).toBe(
      'memory://bucket/a%20b/c.txt?X-Amz-Expires=86400&method=PUT',
    );
    d.clear();
    expect(d.size).toBe(0);
  });

  test('delimiter pagination does not repeat a common prefix', async () => {
    const d = new MemoryDisk();

    for (const key of ['a/1', 'a/2', 'b/1', 'c']) await d.write(key, 'x');

    const p1 = await d.list({ delimiter: '/', maxKeys: 1 });

    expect(p1.commonPrefixes).toEqual([{ prefix: 'a/' }]);
    const p2 = await d.list({
      delimiter: '/',
      maxKeys: 1,
      continuationToken: p1.nextContinuationToken,
    });

    expect(p2.commonPrefixes).toEqual([{ prefix: 'b/' }]);
    const p3 = await d.list({
      delimiter: '/',
      maxKeys: 5,
      continuationToken: p2.nextContinuationToken,
    });

    expect(p3.contents?.map((c) => c.key)).toEqual(['c']);
    expect(p3.isTruncated).toBe(false);
  });

  test('pagination continues past a key that ends in the delimiter', async () => {
    const d = new MemoryDisk();

    for (const key of ['d-', 'd-a', 'd-b']) await d.write(key, 'x');

    const seen: string[] = [];
    let token: string | undefined;

    for (;;) {
      const page = await d.list({
        prefix: 'd-',
        delimiter: '-',
        maxKeys: 1,
        continuationToken: token,
      });

      seen.push(
        ...(page.contents ?? []).map((c) => c.key),
        ...(page.commonPrefixes ?? []).map((c) => c.prefix),
      );

      if (!page.isTruncated) break;

      token = page.nextContinuationToken;
    }

    expect(seen).toEqual(['d-', 'd-a', 'd-b']);
  });

  test('maxKeys 0 is not truncated (so pagination loops end) and maxKeys is capped at 1000', async () => {
    const d = new MemoryDisk();

    await d.write('a', 'x');
    const none = await d.list({ maxKeys: 0 });

    expect(none.isTruncated).toBe(false);
    expect(none.nextContinuationToken).toBeUndefined();
    expect((await d.list({ maxKeys: 5000 })).maxKeys).toBe(1000);
    expect((await d.list({ maxKeys: Number.NaN })).maxKeys).toBe(1000);
  });

  test('keys sort by UTF-8 bytes, as in S3', async () => {
    const d = new MemoryDisk();

    for (const key of ['\u{1F600}', '\uFF5E']) await d.write(key, 'x');

    expect((await d.list()).contents?.map((c) => c.key)).toEqual(['\uFF5E', '\u{1F600}']);
  });

  test('stored bytes are copies, not views of the caller buffer', async () => {
    const d = new MemoryDisk();
    const buf = new Uint8Array([1, 2, 3]);

    await d.write('k', buf);
    buf[0] = 9;
    const out = await d.bytes('k');

    out[1] = 9;
    expect(await d.bytes('k')).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe('StorageModule', () => {
  test('an undefined per-disk option keeps the shared default', () => {
    const storage = new Storage({
      endpoint: 'http://127.0.0.1:9',
      accessKeyId: 'k',
      secretAccessKey: 's',
      disks: { default: { bucket: 'u', endpoint: undefined } },
    });

    expect(storage.presign('x')).toStartWith('http://127.0.0.1:9/u/x?');
  });

  test('file() names the real default disk when it is not an S3 disk', () => {
    const storage = new Storage({ disks: { scratch: new MemoryDisk() } });

    expect(() => storage.file('x')).toThrow(/disk "scratch"/);
    const shared = new MemoryDisk();

    expect(() => new Storage({ disks: { a: shared, b: shared }, default: 'b' }).file('x')).toThrow(
      /disk "b"/,
    );
  });

  test('forRoot() with no options uses Bun.s3 (env defaults)', async () => {
    @Module({ imports: [StorageModule.forRoot()] })
    class M {}
    const app = await Bunavel.create(M);
    const storage = app.get(Storage);

    expect(storage.diskNames).toEqual(['default']);
    const disk = storage.disk();

    expect(disk).toBeInstanceOf(S3Disk);
    expect((disk as S3Disk).client).toBe(Bun.s3);
    await app.close();
  });

  test('forRoot(s3Options) builds one S3 disk; file() returns the native S3File lazily', async () => {
    @Module({
      imports: [
        StorageModule.forRoot({
          bucket: 'b',
          endpoint: 'http://127.0.0.1:1',
          accessKeyId: 'k',
          secretAccessKey: 's',
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);
    const storage = app.get(Storage);
    const file = storage.file('avatars/1.png');

    expect(file.name).toBe('avatars/1.png');
    // Presigning is local: no request is made.
    expect(storage.presign('avatars/1.png', { expiresIn: 30 })).toStartWith(
      'http://127.0.0.1:1/b/avatars/1.png?',
    );
    await app.close();
  });

  test('named disks share top-level S3 options; Storage methods use the default disk', async () => {
    const memory = new MemoryDisk();
    const client = new S3Client({ bucket: 'from-client' });

    @Module({
      imports: [
        StorageModule.forRoot({
          endpoint: 'http://127.0.0.1:1',
          accessKeyId: 'k',
          secretAccessKey: 's',
          disks: { uploads: { bucket: 'uploads' }, backups: client, scratch: memory },
          default: 'scratch',
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);
    const storage = app.get(Storage);

    expect(storage.diskNames).toEqual(['uploads', 'backups', 'scratch']);

    await storage.write('a.txt', 'on scratch');
    expect(await memory.text('a.txt')).toBe('on scratch');
    expect(storage.disk()).toBe(memory);

    const uploads = storage.disk('uploads');

    expect(uploads).toBeInstanceOf(S3Disk);
    expect(uploads.presign('x', { expiresIn: 5 })).toStartWith('http://127.0.0.1:1/uploads/x?');
    expect((storage.disk('backups') as S3Disk).client).toBe(client);
    expect(storage.file('x', { disk: 'uploads' }).name).toBe('x');

    expect(() => storage.file('x')).toThrow(/not an S3Disk/);
    expect(() => storage.disk('nope')).toThrow(/unknown disk "nope"/);
    await app.close();
  });

  test('a single disk not named default becomes the default; several need `default`', () => {
    const only = new MemoryDisk();

    expect(new Storage({ disks: { local: only } }).disk()).toBe(only);
    expect(() => new Storage({ disks: { a: new MemoryDisk(), b: new MemoryDisk() } })).toThrow(
      /none named "default"/,
    );
    expect(() => new Storage({ disks: { a: new MemoryDisk() }, default: 'b' })).toThrow(
      /default disk "b"/,
    );
    expect(() => new Storage({ disks: {} })).toThrow(/empty/);
  });

  test('forRootAsync reads options from another provider', async () => {
    const disk = new MemoryDisk();

    class StorageConfig {
      disk = disk;
    }
    @Module({ providers: [StorageConfig], exports: [StorageConfig] })
    class ConfigM {}
    @Module({
      imports: [
        StorageModule.forRootAsync({
          imports: [ConfigM],
          inject: [StorageConfig],
          useFactory: (c: StorageConfig) => ({ disks: { default: c.disk } }),
        }),
      ],
    })
    class M {}
    const app = await Bunavel.create(M);

    await app.get(Storage).write('k', 'v');
    expect(await disk.text('k')).toBe('v');
    await app.close();
  });

  test('injects into controllers and can be swapped for a memory disk in tests', async () => {
    @Controller('/files')
    class FilesController {
      private readonly storage = inject(Storage);

      @Get('/:key')
      async show(ctx: Ctx<'/:key'>) {
        if (!(await this.storage.exists(ctx.params.key))) throw new NotFoundException();

        return new Response(this.storage.stream(ctx.params.key));
      }
    }
    @Module({
      imports: [StorageModule.forRoot({ bucket: 'prod' })],
      controllers: [FilesController],
    })
    class AppModule {}

    const fake = new MemoryDisk();

    await fake.write('greeting.txt', 'hi there');
    const app = await Test.createTestingModule(AppModule)
      .overrideProvider(Storage)
      .useValue(new Storage({ disks: { default: fake } }))
      .compile();

    expect(await (await app.handle('/files/greeting.txt')).text()).toBe('hi there');
    expect((await app.handle('/files/missing.txt')).status).toBe(404);
    await app.close();
  });
});

describe.skipIf(!S3_ENDPOINT)('S3Disk (via TEST_S3_ENDPOINT)', () => {
  const root = `bunavel-test-${crypto.randomUUID()}/`;
  const client = new S3Client(s3Options);
  const disk = new S3Disk(client);

  afterAll(async () => {
    let page = await client.list({ prefix: root });

    for (;;) {
      await Promise.all((page.contents ?? []).map((c) => client.delete(c.key)));

      if (!page.isTruncated) break;

      page = await client.list({ prefix: root, continuationToken: page.nextContinuationToken });
    }
  });

  diskSuite(() => disk, root);

  test('a presigned URL fetches the object', async () => {
    await disk.write(`${root}signed.txt`, 'signed');
    const res = await fetch(disk.presign(`${root}signed.txt`, { expiresIn: 60 }));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('signed');
  });

  test('Storage via StorageModule round-trips through the native S3File', async () => {
    @Module({ imports: [StorageModule.forRoot(s3Options)] })
    class M {}
    const app = await Bunavel.create(M);
    const storage = app.get(Storage);
    const file = storage.file(`${root}native.txt`);

    await file.write('native');
    expect(await storage.text(`${root}native.txt`)).toBe('native');
    expect(await file.exists()).toBe(true);
    await app.close();
  });
});

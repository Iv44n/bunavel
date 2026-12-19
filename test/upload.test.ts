import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Mount,
  Post,
  UploadedFile,
  UploadedFiles,
  inject,
  parseSize,
  randomFilename,
  type Application,
  type ConfiguresMiddleware,
  type Context,
  type Ctx,
  type MiddlewareConsumer,
  type Next,
} from 'bunavel';
import { MemoryDisk, Storage } from 'bunavel/storage';
import type { Server } from 'bun';
import { rawRequest } from './fixtures/raw-http';
import { listenLocal } from './fixtures/listen';

const AvatarFiles = {
  avatar: UploadedFile({ maxSize: 1024, types: ['image/*'], extensions: ['.png', '.jpg'] }),
};
const Profile = z.object({ name: z.string().min(1), tags: z.array(z.string()).optional() });

const GalleryFiles = {
  photos: UploadedFiles({ maxCount: 3, minCount: 1, maxSize: '1kb', types: ['image/png'] }),
  cover: UploadedFile({ optional: true }),
};

const LimitedFiles = { doc: UploadedFile() };
const SaveFiles = { file: UploadedFile({ maxSize: '1mb' }) };
const JsonBody = z.object({ a: z.string() });
const AnyFiles = { f: UploadedFile({ types: ['*/*'] }) };
const ImageFiles = { f: UploadedFile({ types: ['image/*'] }) };

const disk = new MemoryDisk();
let uploadDir = '';

const describeFile = (f: File) => ({ name: f.name, size: f.size, type: f.type });

@Controller('/up')
class UploadController {
  private readonly storage = inject(Storage);

  @Post('/avatar', { files: AvatarFiles, body: Profile })
  async avatar(ctx: Ctx<'/avatar', { files: typeof AvatarFiles; body: typeof Profile }>) {
    const file: File = ctx.files.avatar;

    return {
      ...describeFile(file),
      isFile: file instanceof File,
      text: await file.text(),
      body: ctx.body,
    };
  }

  @Post('/gallery', { files: GalleryFiles })
  gallery(ctx: Ctx<'/gallery', { files: typeof GalleryFiles }>) {
    const photos: File[] = ctx.files.photos;
    const cover: File | undefined = ctx.files.cover;

    return { photos: photos.map(describeFile), cover: cover?.name ?? null, fields: ctx.body };
  }

  @Post('/limited', { files: LimitedFiles, maxBodySize: 2000 })
  limited(ctx: Ctx<'/limited', { files: typeof LimitedFiles }>) {
    return { size: ctx.files.doc.size };
  }

  // No maxSize anywhere: only the explicit limit or the server's applies.
  @Post('/json', { maxBodySize: '1kb', body: JsonBody })
  json(ctx: Ctx<'/json', { body: typeof JsonBody }>) {
    return ctx.body;
  }

  @Post('/raw')
  async raw(ctx: Ctx<'/raw'>) {
    const body = (await ctx.readBody()) as Record<string, unknown>;
    const form = await ctx.formData();
    const f = body.f;
    const again = form.get('f');

    return {
      name: f instanceof File ? f.name : null,
      same: f instanceof File && again instanceof File && again.name === f.name,
      x: body.x,
    };
  }

  @Post('/save', { files: SaveFiles })
  async save(ctx: Ctx<'/save', { files: typeof SaveFiles }>) {
    const file = ctx.files.file;
    const name = randomFilename(file);
    const local = join(uploadDir, name);

    await Bun.write(local, file);
    await this.storage.write(`uploads/${name}`, file, { type: file.type });

    return { name, local };
  }

  @Get('/ping')
  ping() {
    return 'pong';
  }

  /** Reads ctx.req directly: the route's limit still covers a declared Content-Length. */
  @Post('/direct', { maxBodySize: 100 })
  async direct(ctx: Ctx<'/direct'>) {
    return { length: (await ctx.req.text()).length };
  }

  @Post('/any', { files: AnyFiles })
  any(ctx: Ctx<'/any', { files: typeof AnyFiles }>) {
    return { type: ctx.files.f.type, name: ctx.files.f.name };
  }

  @Post('/image', { files: ImageFiles })
  image(ctx: Ctx<'/image', { files: typeof ImageFiles }>) {
    return { type: ctx.files.f.type, name: ctx.files.f.name };
  }
}

@Mount()
class EchoMount {
  readonly path = '/echo';
  async fetch(req: Request) {
    const form = await req.formData();
    const f = form.get('f');

    return Response.json({ mount: f instanceof File ? await f.text() : null });
  }
}

let seenInMiddleware: unknown;

@Module({
  controllers: [UploadController],
  providers: [EchoMount, { provide: Storage, useValue: new Storage({ disks: { default: disk } }) }],
})
class AppModule implements ConfiguresMiddleware {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(async (ctx: Context, next: Next) => {
        const form = await ctx.formData();
        const f = form.get('f');

        seenInMiddleware = f instanceof File ? await f.text() : null;

        return next();
      })
      .forRoutes(EchoMount);
  }
}

const png = (bytes: number | string = 'PNG', name = 'a.png', type = 'image/png') =>
  new File([typeof bytes === 'number' ? new Uint8Array(bytes) : bytes], name, { type });

type ErrorBody = {
  message: string;
  type: string;
  issues: Array<{ in: string; path: string; message: string }>;
};
const json = async (res: Response) => (await res.json()) as ErrorBody;

function makeForm(entries: Array<[string, string | File]>): FormData {
  const fd = new FormData();

  for (const [k, v] of entries) fd.append(k, v);

  return fd;
}

let app: Application;
let base = '';
let liveServer: Server<unknown>;

beforeAll(async () => {
  uploadDir = await mkdtemp(join(tmpdir(), 'bunavel-upload-'));
  app = await Bunavel.create(AppModule);
  // On 127.0.0.1: a raw-socket test below connects there (see fixtures/raw-http.ts).
  liveServer = await listenLocal(app);
  base = liveServer.url.href.replace(/\/$/, '');
});
afterAll(async () => {
  await app.close();
  await rm(uploadDir, { recursive: true, force: true });
});

/** Every check runs against the live server and app.handle(): both must answer the same. */
const transports = [
  ['live', (path: string, init?: RequestInit) => fetch(`${base}${path}`, init)],
  ['app.handle', (path: string, init?: RequestInit) => app.handle(path, init)],
] as const;

describe.each(transports)('uploads (%s)', (_, send) => {
  const post = (
    path: string,
    body: FormData | string | ReadableStream,
    headers?: Record<string, string>,
  ) => send(path, { method: 'POST', body, headers });

  test('a single value for an array field is accepted as a one-item array', async () => {
    const res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['tags', 'solo'],
        ['avatar', png()],
      ]),
    );

    expect(res.status).toBe(200);
    expect(((await res.json()) as { body: unknown }).body).toEqual({ name: 'Ada', tags: ['solo'] });
    // Other failures still report the original issue.
    const bad = await post(
      '/up/avatar',
      makeForm([
        ['tags', 'solo'],
        ['avatar', png()],
      ]),
    );

    expect(bad.status).toBe(400);
    expect((await json(bad)).issues.map((i) => i.path)).toEqual(['name']);
  });

  test('a field named __proto__ is an ordinary field', async () => {
    const res = await post(
      '/up/gallery',
      makeForm([
        ['__proto__', 'x'],
        ['photos', png('1', 'one.png')],
      ]),
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"fields":{"__proto__":"x"}');
  });

  test("types: ['*/*'] accepts a file with no type", async () => {
    // Bun's FormData sends a File without a type as application/octet-stream.
    const res = await post('/up/any', makeForm([['f', new File(['x'], 'noext')]]));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 'application/octet-stream', name: 'noext' });

    // A part with no Content-Type and a name without an extension has no type at all.
    const bare = await post(
      '/up/any',
      '--B\r\nContent-Disposition: form-data; name="f"; filename="noext"\r\n\r\nx\r\n--B--\r\n',
      { 'content-type': 'multipart/form-data; boundary=B' },
    );

    expect(bare.status).toBe(200);
    expect(await bare.json()).toEqual({ type: '', name: 'noext' });
  });

  test('a handler reading ctx.req directly is still covered by maxBodySize', async () => {
    const ok = await post('/up/direct', 'x'.repeat(50), { 'content-length': '50' });

    expect(await ok.json()).toEqual({ length: 50 });
    const big = await post('/up/direct', 'x'.repeat(500), { 'content-length': '500' });

    expect(big.status).toBe(413);
  });

  test('a valid file arrives as a Bun File, with the text fields validated', async () => {
    const res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['tags', 'a'],
        ['tags', 'b'],
        ['avatar', png()],
      ]),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: 'a.png',
      size: 3,
      type: 'image/png',
      isFile: true,
      text: 'PNG',
      body: { name: 'Ada', tags: ['a', 'b'] },
    });
  });

  test('a missing required file is a 400 listing the field', async () => {
    const res = await post('/up/avatar', makeForm([['name', 'Ada']]));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      statusCode: 400,
      message: 'Validation failed',
      issues: [{ in: 'files', path: 'avatar', message: 'File is required' }],
    });
  });

  test("a browser's empty file input counts as no file", async () => {
    const raw =
      '--B\r\nContent-Disposition: form-data; name="name"\r\n\r\nAda\r\n' +
      '--B\r\nContent-Disposition: form-data; name="avatar"; filename=""\r\n' +
      'Content-Type: application/octet-stream\r\n\r\n\r\n--B--\r\n';
    const res = await post('/up/avatar', raw, {
      'content-type': 'multipart/form-data; boundary=B',
    });

    expect(res.status).toBe(400);
    expect((await json(res)).issues[0]!.message).toBe('File is required');
  });

  test('a file over maxSize is a 413', async () => {
    const res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['avatar', png(1025)],
      ]),
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      statusCode: 413,
      message: "File in 'avatar' is larger than 1024 bytes",
      field: 'avatar',
      maxSize: 1024,
    });
  });

  test('a wrong MIME type or extension is a 400', async () => {
    let res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['avatar', png('x', 'a.txt', 'text/plain')],
      ]),
    );

    expect(res.status).toBe(400);
    expect((await json(res)).issues).toEqual([
      {
        in: 'files',
        path: 'avatar',
        message: "File type 'text/plain' is not accepted (expected image/*)",
      },
      {
        in: 'files',
        path: 'avatar',
        message: "File extension '.txt' is not accepted (expected .png, .jpg)",
      },
    ]);
    res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['avatar', png('x', 'a.gif', 'image/gif')],
      ]),
    );
    expect(res.status).toBe(400);
    expect((await json(res)).issues[0]!.message).toBe(
      "File extension '.gif' is not accepted (expected .png, .jpg)",
    );
  });

  test("File.type is the part's Content-Type, else the file name's; `types` checks it", async () => {
    // What the client claims; it never proves what the bytes are.
    const part = (type: string) =>
      '--B\r\nContent-Disposition: form-data; name="name"\r\n\r\nAda\r\n' +
      `--B\r\nContent-Disposition: form-data; name="avatar"; filename="x.png"\r\n${type}\r\nPNG\r\n--B--\r\n`;
    const upload = (type: string) =>
      post('/up/avatar', part(type), { 'content-type': 'multipart/form-data; boundary=B' });

    // No Content-Type, or application/octet-stream: from the name.
    for (const type of ['', 'Content-Type: application/octet-stream\r\n']) {
      const res = await upload(type);

      expect(res.status).toBe(200);
      expect((await json(res)).type).toBe('image/png');
    }

    const claimed = await upload('Content-Type: text/plain\r\n');

    expect(claimed.status).toBe(400);
    expect((await json(claimed)).issues[0]!).toMatchObject({ in: 'files', path: 'avatar' });
  });

  test('`types` also checks the type of a known extension: x.pdf sent as image/png is refused', async () => {
    const sendAs = (filename: string, type = 'image/png') =>
      post(
        '/up/image',
        `--B\r\nContent-Disposition: form-data; name="f"; filename="${filename}"\r\n` +
          `Content-Type: ${type}\r\n\r\nx\r\n--B--\r\n`,
        { 'content-type': 'multipart/form-data; boundary=B' },
      );

    for (const [name, type] of [
      ['x.pdf', 'application/pdf'],
      ['x.css', 'text/css'],
      ['x.json', 'application/json'],
      ['x.php', 'application/x-httpd-php'],
      // An active-content extension: Bun takes File.type from the name itself.
      ['x.html', 'text/html'],
    ]) {
      const res = await sendAs(name!);

      expect(res.status).toBe(400);
      expect((await json(res)).issues[0]!.message).toBe(
        `File type '${type}' is not accepted (expected image/*)`,
      );
    }

    // The claim and the name agree; an extension Bun doesn't know leaves the claim alone.
    for (const name of ['x.png', 'x.PNG', 'x.zzz', 'noext']) {
      const res = await sendAs(name);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ type: 'image/png', name });
    }

    // A claimed type outside `types` is refused whatever the name.
    expect((await sendAs('x.png', 'text/plain')).status).toBe(400);

    // An extension too long to be one is unknown, not an error.
    const long = `a.${'x'.repeat(5000)}`;
    const res = await sendAs(long);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 'image/png', name: long });
  });

  test('invalid text fields fail body validation', async () => {
    const res = await post(
      '/up/avatar',
      makeForm([
        ['name', ''],
        ['avatar', png()],
      ]),
    );

    expect(res.status).toBe(400);
    expect((await json(res)).issues[0]!).toMatchObject({ in: 'body', path: 'name' });
  });

  test('two files where one is expected, an unexpected file, or text in a file field: 400', async () => {
    let res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['avatar', png()],
        ['avatar', png()],
      ]),
    );

    expect(res.status).toBe(400);
    expect((await json(res)).issues).toEqual([
      { in: 'files', path: 'avatar', message: 'Only one file is accepted' },
    ]);

    res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['avatar', png()],
        ['other', png()],
      ]),
    );
    expect(res.status).toBe(400);
    expect((await json(res)).issues).toEqual([
      { in: 'files', path: 'other', message: 'Unexpected file' },
    ]);

    res = await post(
      '/up/avatar',
      makeForm([
        ['name', 'Ada'],
        ['avatar', 'not a file'],
      ]),
    );
    expect(res.status).toBe(400);
    expect((await json(res)).issues).toEqual([
      { in: 'files', path: 'avatar', message: 'Expected a file' },
      { in: 'files', path: 'avatar', message: 'File is required' },
    ]);
  });

  test('multiple files under one field, with an optional single file', async () => {
    const res = await post(
      '/up/gallery',
      makeForm([
        ['photos', png('1', 'one.png')],
        ['photos', png('22', 'two.png')],
        ['caption', 'hi'],
      ]),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      photos: [
        { name: 'one.png', size: 1, type: 'image/png' },
        { name: 'two.png', size: 2, type: 'image/png' },
      ],
      cover: null,
      fields: { caption: 'hi' },
    });
  });

  test('more than maxCount files is a 413; fewer than minCount a 400', async () => {
    let res = await post(
      '/up/gallery',
      makeForm([1, 2, 3, 4].map((i) => ['photos', png('x', `${i}.png`)] as [string, File])),
    );

    expect(res.status).toBe(413);
    expect((await json(res)).message).toBe("At most 3 files are accepted in 'photos'");

    res = await post('/up/gallery', makeForm([['caption', 'none']]));
    expect(res.status).toBe(400);
    expect((await json(res)).issues).toEqual([
      { in: 'files', path: 'photos', message: 'At least 1 file(s) required' },
    ]);
  });

  test('a non-multipart body is a 415; a malformed one a 400', async () => {
    let res = await post('/up/avatar', JSON.stringify({ name: 'Ada' }), {
      'content-type': 'application/json',
    });

    expect(res.status).toBe(415);
    res = await post('/up/avatar', 'garbage', {
      'content-type': 'multipart/form-data; boundary=B',
    });
    expect(res.status).toBe(400);
    expect((await json(res)).message).toBe('Malformed multipart body');
  });

  test('maxBodySize refuses a larger body with 413, with or without Content-Length', async () => {
    const ok = await post('/up/limited', makeForm([['doc', png(100, 'a.bin')]]));

    expect(ok.status).toBe(200);

    const big = await post('/up/limited', makeForm([['doc', png(5000, 'a.bin')]]));

    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({
      statusCode: 413,
      message: 'Request body is larger than 2000 bytes',
      limit: 2000,
    });

    // A streamed (chunked) body has no Content-Length: it's counted while read.
    const chunks = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 10; i++) c.enqueue(new Uint8Array(500));

        c.close();
      },
    });
    const chunked = await post('/up/limited', chunks, {
      'content-type': 'multipart/form-data; boundary=B',
    });

    expect(chunked.status).toBe(413);
  });

  test('maxBodySize applies to JSON bodies too', async () => {
    const ok = await post('/up/json', JSON.stringify({ a: 'x' }), {
      'content-type': 'application/json',
    });

    expect(await ok.json()).toEqual({ a: 'x' });
    const big = await post('/up/json', JSON.stringify({ a: 'x'.repeat(2000) }), {
      'content-type': 'application/json',
    });

    expect(big.status).toBe(413);
  });

  test('without a files option, ctx.readBody() and ctx.formData() share one parse', async () => {
    const res = await post(
      '/up/raw',
      makeForm([
        ['x', '1'],
        ['f', png('z', 'z.txt')],
      ]),
    );

    expect(await res.json()).toEqual({ name: 'z.txt', same: true, x: '1' });
  });

  test('middleware can read the multipart body of a mount and the mount still gets it', async () => {
    seenInMiddleware = undefined;
    const res = await post('/echo', makeForm([['f', png('hello', 'h.txt')]]));

    expect(await res.json()).toEqual({ mount: 'hello' });
    expect(seenInMiddleware).toBe('hello');
  });

  test('saving: Bun.write to disk and Storage, under a random name', async () => {
    const res = await post('/up/save', makeForm([['file', png('saved!', '../../etc/passwd.png')]]));
    const { name, local } = (await res.json()) as { name: string; local: string };

    expect(name).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(await Bun.file(local).text()).toBe('saved!');
    expect(await disk.text(`uploads/${name}`)).toBe('saved!');
    expect((await disk.stat(`uploads/${name}`)).type).toBe('image/png');
  });
});

describe('upload limits and options', () => {
  test('a chunked body on a limited route works with an empty Host header', async () => {
    // Bun leaves req.url relative here, so the capped body can't be rebuilt as a Request.
    const body =
      '--B\r\nContent-Disposition: form-data; name="doc"; filename="a.bin"\r\n\r\nhi\r\n--B--\r\n';
    const request =
      'POST /up/limited HTTP/1.1\r\nHost: \r\nContent-Type: multipart/form-data; boundary=B\r\n' +
      `Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`;
    const res = await rawRequest(liveServer, request);

    expect(res.statusLine).toBe('HTTP/1.1 200 OK');
    expect(res.body).toContain('{"size":2}');
  });

  test('a limited route answers two requests on one keep-alive connection', async () => {
    const body =
      '--B\r\nContent-Disposition: form-data; name="doc"; filename="a.bin"\r\n\r\nhi\r\n--B--\r\n';
    const post = (close: boolean) =>
      'POST /up/limited HTTP/1.1\r\nHost: localhost\r\nContent-Type: multipart/form-data; boundary=B\r\n' +
      `Content-Length: ${body.length}\r\n${close ? 'Connection: close\r\n' : ''}\r\n${body}`;
    // Both requests on one socket; the second asks the server to close once it has answered.
    const res = await rawRequest(liveServer, post(false) + post(true), { untilClose: true });

    expect(res.status).toBe(200);
    // The second status line follows the first body directly.
    expect(res.raw.match(/HTTP\/1\.1 200 OK\r\n/g)).toHaveLength(2);
  });

  test('the derived limit leaves room for each part’s headers', async () => {
    const Many = { f: UploadedFiles({ maxCount: 8000, maxSize: 1 }) };

    @Controller()
    class C {
      @Post('/many', { files: Many })
      many(ctx: Ctx<'/many', { files: typeof Many }>) {
        return { count: ctx.files.f.length };
      }
    }
    @Module({ controllers: [C] })
    class M {}
    const a = await Bunavel.create(M);
    // 8000 one-byte files: well over 1 MiB of multipart framing, every rule obeyed.
    const fd = makeForm(
      Array.from(
        { length: 8000 },
        (_, i) => ['f', new File(['x'], `file-${i}.bin`)] as [string, File],
      ),
    );
    const res = await a.handle('/many', { method: 'POST', body: fd });

    expect(await res.json()).toEqual({ count: 8000 });
  });

  test("the server's maxRequestBodySize is passed to Bun, which answers 413", async () => {
    const small = await Bunavel.create(AppModule);
    const server = await listenLocal(small, { maxRequestBodySize: 500 });

    try {
      const res = await fetch(`${server.url.href}up/gallery`, {
        method: 'POST',
        body: makeForm([['photos', png(800)]]),
      });

      expect(res.status).toBe(413);
    } finally {
      await small.close();
    }
  });

  test('a body limit is derived from bounded file rules', async () => {
    @Controller()
    class C {
      @Post('/one', { files: { f: UploadedFile({ maxSize: 10 }) } })
      one() {
        return 'ok';
      }
      @Post('/unbounded', { files: { f: UploadedFile() } })
      unbounded() {
        return 'ok';
      }
    }
    @Module({ controllers: [C] })
    class M {}
    const a = await Bunavel.create(M);
    const big = makeForm([
      ['f', png(10)],
      ['pad', 'x'.repeat(1024 * 1024 + 2000)],
    ]);

    // 10 bytes of file + 1 MiB for fields and framing.
    expect((await a.handle('/one', { method: 'POST', body: big })).status).toBe(413);
    const unbounded = await a.handle('/unbounded', {
      method: 'POST',
      body: makeForm([
        ['f', png(10)],
        ['pad', 'x'.repeat(1024 * 1024 + 2000)],
      ]),
    });

    expect(unbounded.status).toBe(200);
  });

  test('parseSize reads byte counts and units', () => {
    expect(parseSize(10)).toBe(10);
    expect(parseSize('1kb')).toBe(1024);
    expect(parseSize('2mb')).toBe(2 * 1024 * 1024);
    expect(parseSize('1.5gb')).toBe(1.5 * 1024 ** 3);
    expect(() => parseSize('ten' as never)).toThrow(TypeError);
    expect(() => parseSize(-1)).toThrow(TypeError);
  });

  test('invalid rules fail when declared', () => {
    expect(() => UploadedFile({ types: ['png'] })).toThrow("'png' is not a MIME type");
    expect(() => UploadedFile({ extensions: ['a.b'] })).toThrow('is not a file extension');
    expect(() => UploadedFiles({ maxCount: 1, minCount: 2 })).toThrow('minCount');
    expect(() => UploadedFiles({ maxCount: -1 })).toThrow('non-negative integer');
  });

  test('randomFilename keeps only a plain extension', () => {
    expect(randomFilename({ name: 'photo.JPG' })).toMatch(/^[0-9a-f-]{36}\.jpg$/);
    expect(randomFilename({ name: 'x.p/hp' })).toMatch(/^[0-9a-f-]{36}$/);
    expect(randomFilename({ name: '.env' })).toMatch(/^[0-9a-f-]{36}$/);
    expect(randomFilename({})).toMatch(/^[0-9a-f-]{36}$/);
  });
});

// Type-level checks (enforced by `bun run typecheck`).
const Single = { f: UploadedFile() };
const Opt = { f: UploadedFile({ optional: true }) };
const Many = { f: UploadedFiles() };
const flag: boolean = Math.random() > 2;
const MaybeOpt = { f: UploadedFile({ optional: flag }) };
const NotOpt = { f: UploadedFile({ optional: false }) };

export class TypeChecks {
  @Post('/f', { files: MaybeOpt })
  f(ctx: Ctx<'/f', { files: typeof MaybeOpt }>) {
    // @ts-expect-error optional may be true: the file may be undefined
    const f: File = ctx.files.f;

    return f;
  }
  @Post('/g', { files: NotOpt })
  g(ctx: Ctx<'/g', { files: typeof NotOpt }>) {
    const f: File = ctx.files.f;

    return f;
  }
  @Post('/a', { files: Single })
  a(ctx: Ctx<'/a', { files: typeof Single }>) {
    const f: File = ctx.files.f;

    return f.name;
  }
  @Post('/b', { files: Opt })
  b(ctx: Ctx<'/b', { files: typeof Opt }>) {
    // @ts-expect-error an optional file may be undefined
    const f: File = ctx.files.f;

    return f;
  }
  @Post('/c', { files: Many })
  c(ctx: Ctx<'/c', { files: typeof Many }>) {
    const f: File[] = ctx.files.f;

    return f.length;
  }
  // @ts-expect-error handler expects files the route doesn't declare
  @Post('/d')
  d(ctx: Ctx<'/d', { files: typeof Single }>) {
    return ctx.files.f;
  }
  @Post('/e')
  e(ctx: Ctx<'/e'>) {
    // @ts-expect-error no files option, no ctx.files fields
    return ctx.files.f;
  }
}

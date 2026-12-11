import { describe, expect, test } from 'bun:test';
import type { Socket } from 'bun';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type Ctx,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

/**
 * A response sent before the request body was read to the end leaves Bun's connection open:
 * Bun's graceful server.stop() waited on it until the idle timeout. close() must not.
 */
class Deny implements CanActivate {
  canActivate(): boolean {
    throw new UnauthorizedException();
  }
}

@Controller('/')
class Uploads {
  @Post('/limited', { maxBodySize: 2000 })
  async limited(ctx: Ctx<'/limited'>) {
    return { size: JSON.stringify(await ctx.readBody()).length };
  }
  @UseGuards(Deny)
  @Post('/guarded')
  guarded() {
    return 'never';
  }
  @Post('/ignores-body')
  ignoresBody() {
    return 'ignored';
  }
  @Post('/partial')
  async partial(ctx: Ctx<'/partial'>) {
    await ctx.req.body!.getReader().read();

    return new Response('partial', { status: 400 });
  }
  @Post('/partial-cancel')
  async partialCancel(ctx: Ctx<'/partial-cancel'>) {
    const reader = ctx.req.body!.getReader();

    await reader.read();
    void reader.cancel().catch(() => {});

    return new Response('partial', { status: 400 });
  }
}

@Module({ controllers: [Uploads] })
class AppModule {}

const chunk = (size: number) => `${size.toString(16)}\r\n${'x'.repeat(size)}\r\n`;

type Framing = 'chunked' | 'content-length';

/**
 * Uploads a 5000-byte body the way a streaming client does: the head first, then ten 500-byte
 * pieces written one by one (chunks, or raw bytes under a Content-Length), keeping the
 * connection open. The server answers after the first piece. (Written in one piece, Bun reads
 * the whole body anyway and nothing is left over.) Resolves with the status once the upload is
 * sent and answered.
 */
async function upload(
  port: number,
  path: string,
  framing: Framing,
): Promise<{ status: number; socket: Socket<undefined> }> {
  let received = '';
  let answered!: (status: number) => void;
  const status = new Promise<number>((resolve) => (answered = resolve));
  const socket = await Bun.connect({
    // The default bind is '*', so this reaches the server over ::1 or 127.0.0.1.
    hostname: 'localhost',
    port,
    socket: {
      data(_s, d) {
        received += d.toString();

        if (received.includes('\r\n\r\n')) answered(Number(received.split(' ')[1]));
      },
    },
  });
  const chunked = framing === 'chunked';

  socket.write(
    `POST ${path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n` +
      (chunked ? 'Transfer-Encoding: chunked\r\n\r\n' : 'Content-Length: 5000\r\n\r\n'),
  );

  for (let i = 0; i < 10; i++) {
    await Bun.sleep(1); // one piece per tick, as a streamed body arrives
    socket.write(chunked ? chunk(500) : 'x'.repeat(500));
  }

  if (chunked) socket.write('0\r\n\r\n');

  return { status: await withTimeout(status, 3000, `a response from ${path}`), socket };
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

describe('close() after an early response to an unfinished upload', () => {
  const cases = [
    ['a 413 from the body limit', '/limited', 413],
    ["a guard's 401", '/guarded', 401],
    ['a 404 for an unknown route', '/nope', 404],
    ['a handler that ignores the body', '/ignores-body', 200],
    ['a handler that read part of the body', '/partial', 400],
    ['a handler that read part of the body, then cancelled it', '/partial-cancel', 400],
  ] as const;

  for (const framing of ['chunked', 'content-length'] as const)
    for (const [name, path, expected] of cases) {
      test(`is prompt after ${name} (${framing} body)`, async () => {
        const app = await Bunavel.create(AppModule);

        app.shutdownTimeout = 5000;
        // The default bind, as in production.
        const server = await app.listen({ port: 0 });
        const { status, socket } = await upload(server.port!, path, framing);

        try {
          expect(status).toBe(expected);
          const start = performance.now();

          await withTimeout(app.close(), 2000, 'close()');
          expect(performance.now() - start).toBeLessThan(1000);
        } finally {
          socket.terminate();
        }
      });
    }

  test('a request written just before close() still gets its whole response', async () => {
    @Controller('/')
    class Big {
      @Get('/big')
      big() {
        return 'z'.repeat(1_000_000);
      }
    }
    @Module({ controllers: [Big] })
    class M {}

    for (const delay of [1, 2, 3]) {
      const app = await Bunavel.create(M);
      const server = await listenLocal(app);
      let received = 0;
      let closed!: () => void;
      const done = new Promise<void>((resolve) => (closed = resolve));
      const socket = await Bun.connect({
        hostname: server.hostname!,
        port: server.port!,
        socket: {
          data: (_s, d) => void (received += d.byteLength),
          close: () => closed(),
        },
      });

      socket.write('GET /big HTTP/1.1\r\nHost: localhost\r\n\r\n');
      await Bun.sleep(delay); // the request is on the wire, maybe not yet dispatched
      await app.close();
      await withTimeout(done, 3000, 'the connection to close');
      expect({ delay, complete: received > 1_000_000 }).toEqual({ delay, complete: true });
    }
  });

  test('a streamed response still in flight is waited for, up to shutdownTimeout', async () => {
    @Controller('/')
    class Slow {
      @Post('/slow')
      slow() {
        let n = 0;

        return new Response(
          new ReadableStream({
            async pull(c) {
              await Bun.sleep(40);
              c.enqueue(new TextEncoder().encode(`${n}\n`));

              if (++n === 5) c.close();
            },
          }),
        );
      }
    }
    @Module({ controllers: [Slow] })
    class M {}
    const app = await Bunavel.create(M);
    const server = await app.listen({ port: 0 });
    const res = await fetch(new URL('/slow', server.url), { method: 'POST' });
    const closing = app.close();

    expect(await res.text()).toBe('0\n1\n2\n3\n4\n');
    await closing;
  });
});

describe('body limits with real uploads', () => {
  test('a 50 MB upload to a limited route gets the whole 413 response', async () => {
    const app = await Bunavel.create(AppModule);
    const server = await app.listen({ port: 0 });

    try {
      const res = await fetch(new URL('/limited', server.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: new Uint8Array(50 * 1024 * 1024),
      });

      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject({ statusCode: 413, limit: 2000 });
    } finally {
      await app.close();
    }
  });
});

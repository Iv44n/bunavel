// A JSON or untyped request without a body validates `undefined`, so a body schema's .default()
// and .optional() apply, received over the network or built in-process. Forms and text keep
// their empty values ({} and '').
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Server } from 'bun';
import { z } from 'zod';
import { Bunavel, Controller, Module, Post, type Application, type Ctx } from 'bunavel';
import { listenLocal } from './fixtures/listen';

const Options = z.object({ limit: z.number().int().default(10) }).default({ limit: 10 });
const Required = z.object({ name: z.string() });
const Maybe = z.object({ name: z.string() }).optional();
// All optional, no default: an empty form passes as {}.
const Filters = z.object({ q: z.string().optional() });
const Text = z.string();

@Controller()
class C {
  @Post('/defaults', { body: Options })
  defaults(ctx: Ctx<'/defaults', { body: typeof Options }>) {
    return ctx.body;
  }

  @Post('/required', { body: Required })
  required(ctx: Ctx<'/required', { body: typeof Required }>) {
    return ctx.body;
  }

  @Post('/maybe', { body: Maybe })
  maybe(ctx: Ctx<'/maybe', { body: typeof Maybe }>) {
    return { got: ctx.body ?? null };
  }

  @Post('/form', { body: Filters })
  form(ctx: Ctx<'/form', { body: typeof Filters }>) {
    return ctx.body;
  }

  @Post('/text', { body: Text })
  text(ctx: Ctx<'/text', { body: typeof Text }>) {
    return { text: ctx.body };
  }
}

@Module({ controllers: [C] })
class M {}

let app: Application;
let server: Server<unknown>;

beforeAll(async () => {
  app = await Bunavel.create(M);
  server = await listenLocal(app);
});

afterAll(async () => {
  await app.close();
});

const transports = [
  ['live', (path: string, init: RequestInit) => fetch(new URL(path, server.url), init)],
  ['app.handle', (path: string, init: RequestInit) => app.handle(path, init)],
] as const;

describe.each(transports)('an empty body (%s)', (_, send) => {
  test('gets the schema default, with or without a JSON content-type', async () => {
    for (const headers of [{}, { 'content-type': 'application/json' }] as Record<
      string,
      string
    >[]) {
      const res = await send('/defaults', { method: 'POST', headers });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ limit: 10 });
    }
  });

  test('an optional body is undefined', async () => {
    const res = await send('/maybe', { method: 'POST' });

    expect(await res.json()).toEqual({ got: null });
  });

  test('a required body is a 400 naming the body', async () => {
    const res = await send('/required', { method: 'POST' });

    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('body');
  });

  test('a body that is sent is validated as before', async () => {
    const res = await send('/defaults', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ limit: 3 }),
    });

    expect(await res.json()).toEqual({ limit: 3 });
  });

  test('an empty form is still {}, and empty text still ""', async () => {
    const form = await send('/form', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });

    expect(form.status).toBe(200);
    expect(await form.json()).toEqual({});
    const text = await send('/text', { method: 'POST', headers: { 'content-type': 'text/plain' } });

    expect(text.status).toBe(200);
    expect(await text.json()).toEqual({ text: '' });
  });
});

test('a chunked (streamed) body is read and validated', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"limit":'));
      controller.enqueue(new TextEncoder().encode('4}'));
      controller.close();
    },
  });
  const res = await fetch(new URL('/defaults', server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });

  expect(await res.json()).toEqual({ limit: 4 });
});

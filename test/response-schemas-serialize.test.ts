// @Serialize() and SerializeInterceptor: a response schema as an interceptor, at its place in
// the chain. Only HTTP route results are serialized: @Sse() events and non-HTTP calls pass.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Server } from 'bun';
import { z } from 'zod';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Serialize,
  SerializeInterceptor,
  Sse,
  UseInterceptors,
  type Application,
  type Context,
  type Ctx,
  type Interceptor,
} from 'bunavel';
import { listenLocal } from './fixtures/listen';

const User = z.object({ id: z.number(), name: z.string() });
const Created = z.object({ id: z.number() });
const IdOnly = z.object({ id: z.number() });
const row = { id: 1, name: 'Ada', passwordHash: 'secret' };

class Envelope implements Interceptor {
  intercept(_ctx: Context, next: () => Promise<unknown>) {
    return next().then((data) => ({ data }));
  }
}

@Controller('serialized')
@Serialize(User)
class SerializedController {
  @Get('/')
  one() {
    return row;
  }

  // A method interceptor runs inside the controller's @Serialize(): User sees the envelope.
  @Get('/wrapped')
  @UseInterceptors(Envelope)
  wrapped() {
    return row;
  }

  @Get('/override')
  @Serialize(Created)
  override() {
    return row;
  }

  @Get('/accepted')
  accepted(ctx: Ctx<'/accepted'>) {
    ctx.status(202);
  }

  @Sse('/events')
  async *events() {
    yield { data: row };
  }

  @Sse('/sync-events')
  *syncEvents() {
    yield { data: row };
  }
}

@Controller('enveloped')
@UseInterceptors(Envelope)
class EnvelopedController {
  // Inside the controller's Envelope: the schema runs on the handler's value.
  @Get('/')
  @Serialize(User)
  one() {
    return row;
  }

  // Two on one method: the one nearest the method is outermost, so IdOnly's output is sent.
  @Get('/stacked')
  @Serialize(User)
  @Serialize(IdOnly)
  stacked() {
    return row;
  }
}

@Module({ controllers: [SerializedController, EnvelopedController] })
class AppModule {}

let app: Application;
let server: Server<unknown>;

beforeAll(async () => {
  app = await Bunavel.create(AppModule);

  app.onUnhandledError = () => {};

  server = await listenLocal(app);
});

afterAll(async () => {
  await app.close();
});

const get = (path: string, init?: RequestInit) => app.handle(path, init);

describe('@Serialize()', () => {
  test('on a controller, shapes every route', async () => {
    expect(await (await get('/serialized')).json()).toEqual({ id: 1, name: 'Ada' });
  });

  test('runs at its place among the interceptors', async () => {
    expect(await (await get('/enveloped')).json()).toEqual({ data: { id: 1, name: 'Ada' } });
    expect((await get('/serialized/wrapped')).status).toBe(500);
  });

  test("a method's runs inside its controller's", async () => {
    // Created strips `name`, then User (outside) fails without it.
    expect((await get('/serialized/override')).status).toBe(500);
  });

  test('stacked on one method, the decorator nearest the method runs last', async () => {
    expect(await (await get('/enveloped/stacked')).json()).toEqual({ data: { id: 1 } });
  });

  test('an empty 2xx passes a single schema', async () => {
    const res = await get('/serialized/accepted');

    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
  });

  test('@Sse() routes stream untouched, on GET and HEAD, async or sync generators', async () => {
    const events = await fetch(`${server.url}serialized/events`);

    expect(events.status).toBe(200);
    expect(await events.text()).toContain('passwordHash');

    const head = await fetch(`${server.url}serialized/events`, { method: 'HEAD' });

    expect(head.status).toBe(200);

    const sync = await fetch(`${server.url}serialized/sync-events`);

    expect(sync.status).toBe(200);
    expect(await sync.text()).toContain('"id":1');
  });
});

describe('SerializeInterceptor', () => {
  test('as a global interceptor, skips @Sse() routes', async () => {
    @Controller()
    class Mixed {
      @Get('/user')
      user() {
        return row;
      }

      @Sse('/events')
      *events() {
        yield { data: row };
      }
    }

    @Module({ controllers: [Mixed] })
    class MixedModule {}

    const global = await Bunavel.create(MixedModule);

    global.useGlobalInterceptors(new SerializeInterceptor(User));
    const listening = await listenLocal(global);

    try {
      expect(await (await fetch(`${listening.url}user`)).json()).toEqual({ id: 1, name: 'Ada' });
      expect((await fetch(`${listening.url}events`)).status).toBe(200);
      expect((await fetch(`${listening.url}events`, { method: 'HEAD' })).status).toBe(200);
    } finally {
      await global.close();
    }
  });

  test("passes anything that isn't an HTTP route's call through untouched", async () => {
    // What a GraphQL resolver, WebSocket message or microservice handler hands interceptors.
    const notHttp = { getType: () => 'rpc' } as unknown as Context;
    const out = await new SerializeInterceptor(User).intercept(notHttp, () => Promise.resolve(row));

    expect(out).toBe(row);
  });

  test('a bad status key names where it was declared', () => {
    expect(() => new SerializeInterceptor({ 42: User })).toThrow(
      "SerializeInterceptor: response schemas are keyed by status code (100-599), got '42'",
    );
    expect(() => {
      class Declared {
        @Serialize({ 42: User })
        find() {}
      }

      return Declared;
    }).toThrow(
      "@Serialize() on find: response schemas are keyed by status code (100-599), got '42'",
    );
  });
});

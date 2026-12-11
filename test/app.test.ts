import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  Bunavel,
  Controller,
  Get,
  Module,
  Post,
  Test,
  inject,
  type Application,
  type Ctx,
} from 'bunavel';
import { AppModule, CONFIG, UsersService } from '../examples/basic/app';
import { listenLocal } from './fixtures/listen';

let app: Application;
let base: string;
const key = { 'x-api-key': 'secret' };

beforeAll(async () => {
  app = await Bunavel.create(AppModule);
  const server = await listenLocal(app, { reusePort: false });

  base = server.url.href.replace(/\/$/, '');
});
afterAll(() => app.close());

describe('routing + DI', () => {
  test('sync handler returning a string', async () => {
    const res = await fetch(`${base}/health`);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
  });

  test('path params and a service from an imported module using a global async config', async () => {
    const res = await fetch(`${base}/hello/ada`);

    expect(await res.json()).toEqual({ message: 'Hello, ada' });
  });

  test('onModuleInit ran', () => {
    expect(app.get(UsersService).initialized).toBe(true);
  });

  test('unknown route → 404 JSON', async () => {
    const res = await fetch(`${base}/nope`);

    expect(res.status).toBe(404);
  });

  test('route table is exposed', () => {
    expect(app.routeList().map((r) => `${r.method} ${r.path}`)).toContain('GET /users/:id');
  });
});

describe('guards, validation, interceptors, filters', () => {
  test('guard rejects without api key', async () => {
    const res = await fetch(`${base}/users`);

    expect(res.status).toBe(401);
  });

  test('body validation with zod → 400 with issues', async () => {
    const res = await fetch(`${base}/users`, {
      method: 'POST',
      headers: { ...key, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '', email: 'not-an-email' }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: Array<{ in: string; path: string }> };

    expect(body.issues.map((i) => i.path).sort()).toEqual(['email', 'name']);
    expect(body.issues[0]!.in).toBe('body');
  });

  test('malformed JSON → 400', async () => {
    const res = await fetch(`${base}/users`, {
      method: 'POST',
      headers: { ...key, 'content-type': 'application/json' },
      body: '{nope',
    });

    expect(res.status).toBe(400);
  });

  test('create → 201 with interceptor header, then fetch with coerced params', async () => {
    const res = await fetch(`${base}/users`, {
      method: 'POST',
      headers: { ...key, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada', email: 'ada@example.com' }),
    });

    expect(res.status).toBe(201);
    expect(res.headers.get('x-response-time')).toMatch(/ms$/);
    const user = (await res.json()) as { id: number };

    const got = await fetch(`${base}/users/${user.id}`, { headers: key });

    expect(await got.json()).toMatchObject({ id: user.id, name: 'Ada' });
  });

  test('query coercion + defaults', async () => {
    const res = await fetch(`${base}/users?limit=1`, { headers: key });

    expect(((await res.json()) as unknown[]).length).toBeLessThanOrEqual(1);
    const bad = await fetch(`${base}/users?limit=abc`, { headers: key });

    expect(bad.status).toBe(400);
  });

  test('params validation', async () => {
    const res = await fetch(`${base}/users/-5`, { headers: key });

    expect(res.status).toBe(400);
  });

  test('HttpException → status + JSON', async () => {
    const res = await fetch(`${base}/users/999`, { headers: key });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ statusCode: 404, message: 'User 999 not found' });
  });

  test('void handler → 204', async () => {
    const created = (await (
      await fetch(`${base}/users`, {
        method: 'POST',
        headers: { ...key, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Bob', email: 'bob@example.com' }),
      })
    ).json()) as { id: number };
    const res = await fetch(`${base}/users/${created.id}`, { method: 'DELETE', headers: key });

    expect(res.status).toBe(204);
  });

  test('@Public metadata bypasses guard; exception filter maps custom error', async () => {
    const res = await fetch(`${base}/users/legacy/ada`);

    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ statusCode: 410, message: 'ada has moved on' });
  });
});

describe('testing module', () => {
  test('overrideProvider swaps a dependency before instantiation', async () => {
    const testApp = await Test.createTestingModule(AppModule)
      .overrideProvider(CONFIG)
      .useValue({ apiKey: 'test', greeting: 'Yo' })
      .compile();

    expect(testApp.get(UsersService).greet('ada')).toBe('Yo, ada');
  });
});

describe('DI errors are descriptive', () => {
  test('missing provider', async () => {
    class Missing {}
    class NeedsMissing {
      dep = inject(Missing);
    }
    @Module({ providers: [NeedsMissing] })
    class Broken {}
    await expect(Bunavel.create(Broken)).rejects.toThrow(/Cannot resolve Missing in module Broken/);
  });

  test('circular dependency', async () => {
    class A {
      b = inject(B);
    }
    class B {
      a = inject(A);
    }
    @Module({ providers: [A, B] })
    class Cyclic {}
    await expect(Bunavel.create(Cyclic)).rejects.toThrow(/Circular dependency detected: A → B → A/);
  });

  test('non-exported provider is not visible to importers', async () => {
    class Hidden {}
    @Module({ providers: [Hidden] })
    class Inner {}
    class Consumer {
      h = inject(Hidden);
    }
    @Module({ imports: [Inner], providers: [Consumer] })
    class Outer {}
    await expect(Bunavel.create(Outer)).rejects.toThrow(/Cannot resolve Hidden in module Outer/);
  });
});

describe('controller inheritance does not leak routes into the parent', () => {
  test('subclass routes stay on the subclass', async () => {
    @Controller('/base')
    class BaseController {
      @Get('/a')
      a() {
        return 'a';
      }
    }
    @Controller('/child')
    class ChildController extends BaseController {
      @Get('/b')
      b() {
        return 'b';
      }
    }
    @Module({ controllers: [BaseController, ChildController] })
    class M {}
    const a = await Bunavel.create(M);
    const paths = a
      .routeList()
      .map((r) => r.path)
      .sort();

    expect(paths).toEqual(['/base/a', '/child/a', '/child/b']);
  });
});

// ---------------------------------------------------------------------------
// Compile-time checks: `tsc --noEmit` fails if any of these stop erroring.

const Body = z.object({ n: z.number() });

@Controller()
class TypeChecks {
  @Get('/:id')
  ok(ctx: Ctx<'/:id'>) {
    const id: string = ctx.params.id;

    return id;
  }

  // @ts-expect-error — handler expects params the path does not declare
  @Get('/static')
  wrongParams(ctx: Ctx<'/:id'>) {
    return ctx.params.id;
  }

  // @ts-expect-error — handler's body type doesn't match the declared schema
  @Post('/', { body: Body })
  wrongBody(ctx: Ctx<'/', { body: z.ZodString }>) {
    return ctx.body;
  }
}
const Wide = z.object({ n: z.number(), extra: z.string() });

@Controller()
class SubsetTypeCheck {
  // @ts-expect-error — handler expects a wider body ({ n, extra }) than the schema produces
  @Post('/', { body: Body })
  wider(ctx: Ctx<'/', { body: typeof Wide }>) {
    return ctx.body.extra;
  }
}
void TypeChecks;
void SubsetTypeCheck;

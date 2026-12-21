// Typechecked by tsconfig.types.json: what bunavel/client accepts and returns for the map
// `bunavel routes` wrote for test/fixtures/client-app (calls run in test/client.test.ts).
import { ClientError, createClient, type ErrorBody, type Route } from 'bunavel/client';
import type { Ctx } from 'bunavel';
import type { z } from 'zod';
import type { ApiRoutes } from '../fixtures/client-app/src/api.routes';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

declare const api: ReturnType<typeof createClient<ApiRoutes>>;

export async function results() {
  // The handler's return type as JSON: Date → string.
  const created = await api.post('/users', {
    body: {
      email: 'ada@x.dev',
      name: 'Ada',
      password: 'longenough',
      confirmPassword: 'longenough',
      birthday: '1815-12-10',
    },
  });
  const createdIs: Equal<
    typeof created,
    { id: number; email: string; name: string; role: 'member' | 'admin'; birthday: string }
  > = true;
  // Coerced params take a number or a string; async handlers unwrap.
  const found = await api.get('/users/:id', { params: { id: 1 } });
  const foundId: Equal<typeof found.id, number> = true;
  // A query with defaults: the options are optional; the output has the parsed number.
  const page = await api.get('/users');
  const pageIs: Equal<typeof page.page, number> = true;
  // A void handler gives undefined.
  const removed = await api.delete('/users/:id', { params: { id: '1' } });
  const removedIs: Equal<typeof removed, undefined> = true;
  // Functions drop out of the JSON.
  const health = await api.get('/misc/health');
  const healthIs: Equal<typeof health, { ok: true; at: string }> = true;
  // A Response gives unknown.
  const raw = await api.get('/misc/raw');
  const rawIs: Equal<typeof raw, unknown> = true;
  // Two classes named UsersController keep their own types.
  const admins = await api.get('/admin/users');
  const adminsIs: Equal<typeof admins, { id: number; admin: boolean }[]> = true;

  // A top-level null is an empty answer (undefined); a key holding undefined may be missing.
  const maybe = await api.get('/misc/maybe/:on', { params: { on: 'yes' } });
  const maybeIs: Equal<typeof maybe, { a: number; note?: string } | undefined> = true;
  // A response schema named in Ctx: its output, not what the handler returns.
  const pub = await api.get('/misc/public');
  const pubIs: Equal<typeof pub, { id: number }> = true;
  // A default export and a private handler (untyped).
  const defaults = await api.get('/defaults');
  const defaultsIs: Equal<typeof defaults, { default: boolean }> = true;
  const hidden = await api.get('/misc/hidden');
  const hiddenIs: Equal<typeof hidden, unknown> = true;

  void [createdIs, foundId, pageIs, removedIs, healthIs, rawIs, adminsIs];
  void [maybeIs, pubIs, defaultsIs, hiddenIs];
  // ':from-:to' is one param named to; a rest param is named after the '*'.
  void api.get('/misc/range/:from-:to', { params: { to: '1-5' } });
  void api.get('/misc/files/*path', { params: { path: 'a/b' } });
  void api.post('/misc/avatar', { body: new FormData() });
}

declare const Public: z.ZodObject<{ id: z.ZodNumber }>;

declare class Empties {
  maybe(ctx: Ctx<'/e', { response: typeof Public }>): { id: number; secret: string } | undefined;
}

export async function responseThatMayBeEmpty() {
  const client = createClient<{ 'GET /e': Route<Empties, 'maybe'> }>('http://h');
  const e = await client.get('/e');
  const eIs: Equal<typeof e, { id: number } | undefined> = true;

  void eIs;
}

export async function errors() {
  const result = await api.safe.get('/users/:id', { params: { id: 1 } });

  if (result.ok) {
    const dataIs: Equal<typeof result.data.id, number> = true;

    void dataIs;
  } else {
    const errorIs: Equal<typeof result.error, ErrorBody | string | undefined> = true;
    const statusIs: Equal<typeof result.status, number> = true;

    void [errorIs, statusIs];
  }

  // Declared error statuses narrow; every other status has an ErrorBody.
  const item = await api.safe.get('/misc/item/:id', { params: { id: 'a' } });

  if (!item.ok && item.status === 404) {
    const notFound: Equal<typeof item.error, { statusCode: 404; message: string; id: string }> =
      true;

    void notFound;
  } else if (!item.ok) {
    const other: Equal<typeof item.error, ErrorBody | string | undefined> = true;
    const notDeclared: Equal<Extract<typeof item.status, 404>, never> = true;

    void [other, notDeclared];
  } else {
    const data: Equal<typeof item.data, { id: string }> = true;

    void data;
  }

  // An empty string result is still a string.
  const empty = await api.get('/misc/empty');
  const emptyIs: Equal<typeof empty, string> = true;

  void emptyIs;

  const error = new ClientError(400, undefined, new Response());
  const issue = error.issues?.[0];
  const inIs: Equal<
    NonNullable<typeof issue>['in'],
    'body' | 'query' | 'params' | 'headers' | 'files' | 'args'
  > = true;

  void inIs;
  // Headers from a schema are optional (the client may send them) but checked.
  void api.get('/misc/tenant');
  void api.get('/misc/tenant', { headers: { 'x-tenant': 'acme', 'x-other': '1' } });
}

declare const NotFound: z.ZodObject<{ code: z.ZodString }>;
declare const OnlyErrors: { 404: typeof NotFound };
declare const Quoted: { '200': typeof Public; '404': typeof NotFound };

declare class Maps {
  onlyErrors(ctx: Ctx<'/o', { response: typeof OnlyErrors }>): { id: string; extra: number };
  quoted(ctx: Ctx<'/q', { response: typeof Quoted }>): { id: number; secret: string };
}

export async function responseMaps() {
  const client = createClient<{
    'GET /o': Route<Maps, 'onlyErrors'>;
    'GET /q': Route<Maps, 'quoted'>;
  }>('http://h');
  // Only error statuses: the success is typed from what the handler returns.
  const o = await client.safe.get('/o');

  if (o.ok) {
    const dataIs: Equal<typeof o.data, { id: string; extra: number }> = true;

    void dataIs;
  } else if (o.status === 404) {
    const errorIs: Equal<typeof o.error, { code: string }> = true;

    void errorIs;
  }

  // Quoted status keys count like numeric ones.
  const q = await client.safe.get('/q');

  if (q.ok) {
    const dataIs: Equal<typeof q.data, { id: number }> = true;

    void dataIs;
  } else if (q.status === 404) {
    const errorIs: Equal<typeof q.error, { code: string }> = true;

    void errorIs;
  }
}

export function mistakes() {
  // @ts-expect-error x-tenant must be acme or globex
  void api.get('/misc/tenant', { headers: { 'x-tenant': 'initech' } });
  // @ts-expect-error no such route
  void api.get('/user/:id', { params: { id: 1 } });
  // @ts-expect-error wrong method for this path
  void api.post('/users/:id', { params: { id: 1 } });
  // @ts-expect-error params are required
  void api.get('/users/:id');
  void api.post('/users', {
    // @ts-expect-error the body misses confirmPassword (the schema's input, not its output)
    body: { email: 'a@b.c', name: 'Ab', password: 'x'.repeat(8), birthday: '2000-01-01' },
  });
  // @ts-expect-error role must be member or admin
  void api.get('/users', { query: { role: 'owner' } });
  // @ts-expect-error no such path param
  void api.get('/misc/echo/:word', { params: { wrd: 'x' } });
  // @ts-expect-error a multipart route takes FormData
  void api.post('/misc/avatar', { body: { avatar: 1 } });
  // @ts-expect-error SSE routes are not in the map
  void api.get('/misc/ticks');
  // @ts-expect-error a GET sends no body
  void api.get('/misc/health', { body: { a: 1 } });
}

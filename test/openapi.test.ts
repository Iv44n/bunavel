import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  Bunavel,
  Controller,
  Delete,
  Get,
  Head,
  Module,
  Mount,
  Patch,
  Post,
  Put,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type Ctx,
  type StandardSchemaV1,
} from 'bunavel';
import { AuthGuard, AuthModule, Public, Roles } from 'bunavel/auth';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiExcludeController,
  ApiExcludeEndpoint,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiSecurity,
  ApiTags,
  OpenApiModule,
  createDocument,
  toOpenApiPath,
  type JsonSchema,
  type OpenApiDocument,
  type OpenApiDocumentOptions,
  type OperationObject,
  type ParameterObject,
  type ReferenceObject,
  type RequestBodyObject,
  type ResponseObject,
} from 'bunavel/openapi';
import { WebSocketGateway } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

// ------------------------------------------------------------------ helpers

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Resolve a local JSON pointer ('#/components/schemas/User') in the document. */
function resolvePointer(doc: unknown, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;

  let at: unknown = doc;

  for (const raw of ref.slice(2).split('/')) {
    const key = decodeURIComponent(raw).replaceAll('~1', '/').replaceAll('~0', '~');

    if (!isRecord(at)) return undefined;

    at = at[key];
  }

  return at;
}

function collectRefs(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) collectRefs(v, out);
  else if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (k === '$ref' && typeof v === 'string') out.push(v);
      else collectRefs(v, out);
    }
  }

  return out;
}

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/**
 * Structural checks for a well-formed OpenAPI 3.1 document (the parts a generator can get
 * wrong): required fields, path templating matching path parameters, unique operationIds and
 * parameters, non-empty responses, every $ref resolving inside the document, and no leftover
 * per-schema `$defs` / `$schema` (which would point at the wrong root inside OpenAPI).
 */
function validateOpenApi31(doc: OpenApiDocument): string[] {
  const errors: string[] = [];
  const json: unknown = JSON.parse(JSON.stringify(doc));

  if (!/^3\.1\.\d+$/.test(doc.openapi)) errors.push(`openapi: ${doc.openapi}`);

  if (typeof doc.info?.title !== 'string') errors.push('info.title missing');

  if (typeof doc.info?.version !== 'string') errors.push('info.version missing');

  if (!isRecord(doc.paths)) errors.push('paths missing');

  const operationIds = new Set<string>();

  for (const [path, item] of Object.entries(doc.paths)) {
    if (!path.startsWith('/')) errors.push(`path '${path}' must start with /`);

    const templated = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);

    for (const [key, value] of Object.entries(item)) {
      if (!METHODS.includes(key)) continue;

      const op = value as OperationObject;
      const where = `${key.toUpperCase()} ${path}`;

      if (op.operationId) {
        if (operationIds.has(op.operationId))
          errors.push(`duplicate operationId ${op.operationId}`);

        operationIds.add(op.operationId);
      }

      if (!isRecord(op.responses) || Object.keys(op.responses).length === 0) {
        errors.push(`${where}: no responses`);
      }

      for (const [status, res] of Object.entries(op.responses ?? {})) {
        if (!/^([1-5]\d\d|[1-5]XX|default)$/.test(status))
          errors.push(`${where}: status ${status}`);

        if (!('$ref' in res) && typeof res.description !== 'string') {
          errors.push(`${where}: response ${status} has no description`);
        }
      }

      const params = (op.parameters ?? []).filter((p): p is ParameterObject => !('$ref' in p));
      const seen = new Set<string>();

      for (const p of params) {
        const id = `${p.in}:${p.name}`;

        if (seen.has(id)) errors.push(`${where}: duplicate parameter ${id}`);

        seen.add(id);

        if (!['path', 'query', 'header', 'cookie'].includes(p.in))
          errors.push(`${where}: in ${p.in}`);

        if (p.in === 'path' && p.required !== true)
          errors.push(`${where}: path ${p.name} not required`);

        if (p.in === 'path' && !templated.includes(p.name)) {
          errors.push(`${where}: path parameter ${p.name} not in the path`);
        }

        if (!p.schema) errors.push(`${where}: parameter ${p.name} has no schema`);
      }

      for (const name of templated) {
        if (!params.some((p) => p.in === 'path' && p.name === name)) {
          errors.push(`${where}: {${name}} has no path parameter`);
        }
      }

      if (op.requestBody && !('$ref' in op.requestBody) && !isRecord(op.requestBody.content)) {
        errors.push(`${where}: requestBody without content`);
      }
    }
  }

  for (const ref of collectRefs(json)) {
    if (resolvePointer(json, ref) === undefined) errors.push(`unresolved $ref ${ref}`);
  }

  const text = JSON.stringify(json);

  if (text.includes('"$defs"')) errors.push('leftover $defs');

  if (text.includes('"$schema"')) errors.push('leftover $schema');

  for (const name of Object.keys(doc.components?.schemas ?? {})) {
    if (!/^[\w.-]+$/.test(name)) errors.push(`bad component name ${name}`);
  }

  return errors;
}

const op = (doc: OpenApiDocument, method: string, path: string): OperationObject => {
  const found = (doc.paths[path] as Record<string, OperationObject> | undefined)?.[method];

  if (!found) throw new Error(`no ${method} ${path} in ${Object.keys(doc.paths).join(', ')}`);

  return found;
};

const params = (o: OperationObject) => (o.parameters ?? []) as ParameterObject[];
const body = (o: OperationObject) => o.requestBody as RequestBodyObject;
const response = (o: OperationObject, status: string) => o.responses[status] as ResponseObject;

let warnings: string[] = [];
let warnSpy: ReturnType<typeof spyOn> | undefined;

function captureWarnings() {
  warnings = [];
  warnSpy = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  });
}

afterEach(() => {
  warnSpy?.mockRestore();
  warnSpy = undefined;
});

// --------------------------------------------------------------- fixtures

const Address = z
  .object({ city: z.string() })
  .meta({ id: 'Address', description: 'Postal address' });
const User = z
  .object({
    id: z.string(),
    name: z.string().min(1),
    address: Address.optional(),
    tags: z.array(z.string()).default([]),
  })
  .meta({ id: 'User' });
const CreateUser = z.object({ name: z.string().min(1).describe('Display name'), address: Address });
const ListQuery = z.object({
  page: z.coerce.number().int().min(1).optional().describe('Page number'),
  q: z.string(),
  old: z.string().optional().meta({ deprecated: true }),
});
const IdParams = z.object({ id: z.string().uuid().describe('User id') });
const TenantHeaders = z.object({
  'x-tenant': z.string().describe('Tenant id'),
  'x-trace': z.string().optional(),
  authorization: z.string(),
});

@Controller('/users')
class UsersController {
  @Get('/', { query: ListQuery })
  @ApiOkResponse({ type: User, isArray: true, description: 'A page of users' })
  list(ctx: Ctx<'/', { query: typeof ListQuery }>) {
    return [ctx.query.q];
  }

  @Get('/:id', { params: IdParams, headers: TenantHeaders })
  @ApiOkResponse({ type: User })
  @ApiNotFoundResponse()
  @ApiOperation({ summary: 'Find a user', description: 'By id.' })
  find(ctx: Ctx<'/:id', { params: typeof IdParams }>) {
    return { id: ctx.params.id };
  }

  @Post('/', { body: CreateUser })
  @ApiCreatedResponse({ type: User })
  create(ctx: Ctx<'/', { body: typeof CreateUser }>) {
    return ctx.body;
  }

  @Put('/:id')
  @ApiOperation({ deprecated: true, operationId: 'replaceUser' })
  replace() {}

  @Delete('/:id')
  @ApiNoContentResponse()
  remove() {}

  @Patch('/:orgId/members/:id')
  member() {}
}

@Controller('/files')
@ApiTags('Storage')
class FilesController {
  @Get('/*')
  read() {}

  @Get('/named/*rest')
  @ApiTags('Extra')
  named() {}

  @Head('/range/:from-:to')
  range() {}
}

@Controller('/hidden')
@ApiExcludeController()
class HiddenController {
  @Get('/')
  get() {}
}

@Controller('/misc')
class MiscController {
  @Get('/visible')
  visible() {}

  @Get('/internal')
  @ApiExcludeEndpoint()
  internal() {}
}

@Mount()
class Webhooks {
  readonly path = '/webhooks';
  fetch() {
    return new Response('ok');
  }
}

@WebSocketGateway('/ws')
class Chat {}

@Module({
  controllers: [UsersController, FilesController, HiddenController, MiscController],
  providers: [Webhooks, Chat],
})
class AppModule {}

const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function appDocument(options: Parameters<typeof createDocument>[1] = {}) {
  const app = await Bunavel.create(AppModule);

  app.mount('/legacy', () => new Response('legacy'));
  const dir = mkdtempSync(join(tmpdir(), 'bunavel-openapi-'));

  dirs.push(dir);
  app.useStaticAssets(dir, { prefix: '/assets' });

  return { app, doc: createDocument(app, options) };
}

// ------------------------------------------------------------------ tests

describe('paths', () => {
  test('converts Bun route syntax to OpenAPI templates', () => {
    expect(toOpenApiPath('/users/:id')).toEqual({
      path: '/users/{id}',
      params: [{ name: 'id', wildcard: false }],
    });
    expect(toOpenApiPath('/files/*').path).toBe('/files/{wildcard}');
    expect(toOpenApiPath('/files/*rest')).toEqual({
      path: '/files/{rest}',
      params: [{ name: 'rest', wildcard: true }],
    });
    // Bun names a segment after its last ':'.
    expect(toOpenApiPath('/r/:from-:to').path).toBe('/r/{to}');
    expect(toOpenApiPath('/').path).toBe('/');
    expect(toOpenApiPath('/a/:wildcard/*').path).toBe('/a/{wildcard}/{wildcard_}');
  });

  test('app.routeDefinitions() exposes kinds, schemas and guards', async () => {
    const { app } = await appDocument();
    const defs = app.routeDefinitions();
    const find = defs.find((d) => d.path === '/users/:id' && d.method === 'GET')!;

    expect(find).toMatchObject({
      kind: 'controller',
      controller: UsersController,
      handler: 'find',
      schemas: { params: IdParams, headers: TenantHeaders },
      guards: [],
    });
    const kinds = (kind: string) => defs.filter((d) => d.kind === kind).map((d) => d.path);

    expect(kinds('mount')).toEqual(['/legacy', '/legacy/*', '/webhooks', '/webhooks/*']);
    expect(kinds('static')).toEqual(['/assets/*']);
    expect(kinds('gateway')).toEqual(['/ws']);
    expect(defs.find((d) => d.path === '/webhooks')!.controller).toBe(Webhooks);
    // routeList() stays the printable summary of the same routes.
    expect(app.routeList()).toHaveLength(defs.length);
  });

  test('documents controller routes only: no mounts, static files, gateways or excluded routes', async () => {
    const { app, doc } = await appDocument();

    expect(Object.keys(doc.paths).sort()).toEqual([
      '/files/named/{rest}',
      '/files/range/{to}',
      '/files/{wildcard}',
      '/misc/visible',
      '/users',
      '/users/{id}',
      '/users/{orgId}/members/{id}',
    ]);
    // ...though they are all real routes.
    const listed = app.routeList().map((r) => r.path);

    expect(listed).toEqual(
      expect.arrayContaining([
        '/webhooks',
        '/legacy/*',
        '/assets/*',
        '/ws',
        '/hidden',
        '/misc/internal',
      ]),
    );
    expect(Object.keys(doc.paths['/users/{id}']!).sort()).toEqual(['delete', 'get', 'put']);
    expect(Object.keys(doc.paths['/files/range/{to}']!)).toEqual(['head']);
  });

  test('wildcards become a described path parameter', async () => {
    const { doc } = await appDocument();

    expect(params(op(doc, 'get', '/files/{wildcard}'))).toEqual([
      {
        name: 'wildcard',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: "The rest of the path after the prefix (may contain '/')",
      },
    ]);
    expect(params(op(doc, 'get', '/files/named/{rest}'))[0]!.name).toBe('rest');
  });

  test('path parameters without a schema are required strings', async () => {
    const { doc } = await appDocument();

    expect(params(op(doc, 'patch', '/users/{orgId}/members/{id}'))).toEqual([
      { name: 'orgId', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
    ]);
  });
});

describe('schemas', () => {
  test('query schema properties become query parameters', async () => {
    const { doc } = await appDocument();
    const list = params(op(doc, 'get', '/users'));

    expect(list.map((p) => [p.name, p.in, p.required])).toEqual([
      ['page', 'query', false],
      ['q', 'query', true],
      ['old', 'query', false],
    ]);
    const page = list[0]!;

    expect(page.description).toBe('Page number');
    expect(page.schema).toMatchObject({ type: 'integer', minimum: 1 });
    expect(list[2]!.deprecated).toBe(true);
  });

  test('params and headers schemas; the spec-ignored Authorization header is skipped', async () => {
    const { doc } = await appDocument();
    const find = params(op(doc, 'get', '/users/{id}'));

    expect(find.map((p) => [p.name, p.in, p.required])).toEqual([
      ['id', 'path', true],
      ['x-tenant', 'header', true],
      ['x-trace', 'header', false],
    ]);
    expect(find[0]).toMatchObject({
      description: 'User id',
      schema: { type: 'string', format: 'uuid' },
    });
    expect(find[1]!.description).toBe('Tenant id');
  });

  test('request bodies use the input schema, with named schemas hoisted into components', async () => {
    const { doc } = await appDocument();
    const create = body(op(doc, 'post', '/users'));

    expect(create.required).toBe(true);
    const schema = create.content['application/json']!.schema!;

    expect(schema).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, description: 'Display name' },
        address: { $ref: '#/components/schemas/Address' },
      },
      required: ['name', 'address'],
    });
    expect(doc.components!.schemas!.Address).toMatchObject({
      type: 'object',
      description: 'Postal address',
    });
  });

  test('responses use the output schema; a different input/output shape gets its own name', async () => {
    @Controller('/io')
    class Io {
      @Post('/', { body: User })
      @ApiOkResponse({ type: User })
      echo() {}
    }
    @Module({ controllers: [Io] })
    class IoModule {}
    const doc = createDocument(await Bunavel.create(IoModule));
    const o = op(doc, 'post', '/io');

    expect(body(o).content['application/json']!.schema).toEqual({
      $ref: '#/components/schemas/User',
    });
    expect(response(o, '200').content!['application/json']!.schema).toEqual({
      $ref: '#/components/schemas/UserOutput',
    });
    const schemas = doc.components!.schemas!;

    // zod's output: defaults make 'tags' required, and objects are closed.
    expect(schemas.User!.required).toEqual(['id', 'name']);
    expect(schemas.UserOutput!.required).toEqual(['id', 'name', 'tags']);
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('isArray wraps the response schema', async () => {
    const { doc } = await appDocument();
    const res = response(op(doc, 'get', '/users'), '200');

    expect(res.description).toBe('A page of users');
    // Only used in responses here, so the output shape has the plain name...
    expect(res.content!['application/json']!.schema).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/User' },
    });
    // ...while Address is also a request input, which keeps the plain name.
    const user = doc.components!.schemas!.User as { properties: Record<string, unknown> };

    expect(user.properties.address).toEqual({ $ref: '#/components/schemas/AddressOutput' });
  });

  test('recursive schemas are hoisted so their self-references resolve', async () => {
    type Node = { name: string; children: Node[] };
    const NodeSchema: z.ZodType<Node> = z.object({
      name: z.string(),
      get children() {
        return z.array(NodeSchema);
      },
    });
    const Tree = z.object({ root: NodeSchema });

    @Controller('/tree')
    class TreeController {
      @Post('/', { body: NodeSchema })
      node() {}
      @Put('/', { body: Tree })
      tree() {}
    }
    @Module({ controllers: [TreeController] })
    class TreeModule {}
    const doc = createDocument(await Bunavel.create(TreeModule));

    expect(body(op(doc, 'post', '/tree')).content['application/json']!.schema).toEqual({
      $ref: '#/components/schemas/TreeControllerNodeBody',
    });
    expect(doc.components!.schemas!.TreeControllerNodeBody).toMatchObject({
      properties: { children: { items: { $ref: '#/components/schemas/TreeControllerNodeBody' } } },
    });
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('a query schema that is not a plain object is one form-exploded parameter', async () => {
    const Either = z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]);

    @Controller('/u')
    class U {
      @Get('/', { query: Either })
      get() {}
    }
    @Module({ controllers: [U] })
    class UModule {}
    const doc = createDocument(await Bunavel.create(UModule));

    expect(params(op(doc, 'get', '/u'))).toEqual([
      {
        name: 'query',
        in: 'query',
        style: 'form',
        explode: true,
        schema: { anyOf: [expect.any(Object), expect.any(Object)] },
      },
    ]);
  });

  test("schemas that can't be converted are documented as any value, with a warning", async () => {
    captureWarnings();
    const plain: StandardSchemaV1<unknown, string> = {
      '~standard': { version: 1, vendor: 'handmade', validate: (v) => ({ value: String(v) }) },
    };

    @Controller('/c')
    class C {
      @Post('/', { body: plain })
      @ApiOkResponse({ type: z.string().transform((s) => s.length) })
      post() {}
    }
    @Module({ controllers: [C] })
    class CModule {}
    const doc = createDocument(await Bunavel.create(CModule));
    const o = op(doc, 'post', '/c');

    expect(body(o).content['application/json']!.schema).toEqual({});
    expect(response(o, '200').content!['application/json']!.schema).toEqual({});
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("POST /c body: a 'handmade' schema has no Standard JSON Schema");
    expect(warnings[1]).toContain('Transforms cannot be represented');
  });

  test('a schemaConverter handles other libraries, and can defer to the built-in conversion', async () => {
    const plain: StandardSchemaV1<unknown, string> = {
      '~standard': { version: 1, vendor: 'handmade', validate: (v) => ({ value: String(v) }) },
    };

    @Controller('/c')
    class C {
      @Post('/', { body: plain, query: z.object({ n: z.string() }) })
      post() {}
    }
    @Module({ controllers: [C] })
    class CModule {}
    const seen: string[] = [];
    const doc = createDocument(await Bunavel.create(CModule), {
      schemaConverter: (schema, { io }) => {
        seen.push(`${schema['~standard'].vendor}:${io}`);

        return schema['~standard'].vendor === 'handmade'
          ? { $schema: 'http://json-schema.org/draft-07/schema#', type: 'string', definitions: {} }
          : undefined;
      },
    });
    const o = op(doc, 'post', '/c');

    expect(body(o).content['application/json']!.schema).toEqual({ type: 'string' });
    expect(params(o)[0]!.schema).toEqual({ type: 'string' });
    expect(seen.sort()).toEqual(['handmade:input', 'zod:input']);
  });

  test('libraryOptions reach the Standard JSON Schema converter', async () => {
    @Controller('/d')
    class D {
      @Post('/', { body: z.object({ at: z.date() }) })
      post() {}
    }
    @Module({ controllers: [D] })
    class DModule {}
    const doc = createDocument(await Bunavel.create(DModule), {
      libraryOptions: { unrepresentable: 'any' },
    });

    expect(body(op(doc, 'post', '/d')).content['application/json']!.schema).toMatchObject({
      properties: { at: {} },
    });
  });

  test('same-named different schemas get distinct component names', async () => {
    const A = z.object({ a: z.string() }).meta({ id: 'Thing' });
    const B = z.object({ b: z.number() }).meta({ id: 'Thing' });

    @Controller('/t')
    class T {
      @Post('/a', { body: A })
      a() {}
      @Post('/b', { body: B })
      b() {}
      @Post('/a2', { body: A })
      a2() {}
    }
    @Module({ controllers: [T] })
    class TModule {}
    const doc = createDocument(await Bunavel.create(TModule));
    const ref = (path: string) => body(op(doc, 'post', path)).content['application/json']!.schema;

    expect(ref('/t/a')).toEqual({ $ref: '#/components/schemas/Thing' });
    expect(ref('/t/b')).toEqual({ $ref: '#/components/schemas/Thing2' });
    expect(ref('/t/a2')).toEqual({ $ref: '#/components/schemas/Thing' });
  });
});

describe('operations and decorators', () => {
  test('operationIds, tags, summaries, descriptions and deprecation', async () => {
    const { doc } = await appDocument();
    const find = op(doc, 'get', '/users/{id}');

    expect(find.operationId).toBe('UsersController_find');
    expect(find.summary).toBe('Find a user');
    expect(find.description).toBe('By id.');
    expect(find.tags).toEqual(['Users']);
    const replace = op(doc, 'put', '/users/{id}');

    expect(replace.operationId).toBe('replaceUser');
    expect(replace.deprecated).toBe(true);
    expect(op(doc, 'get', '/files/{wildcard}').tags).toEqual(['Storage']);
    expect(op(doc, 'get', '/files/named/{rest}').tags).toEqual(['Storage', 'Extra']);
    expect(doc.tags!.map((t) => t.name)).toEqual(['Users', 'Storage', 'Extra', 'Misc']);
  });

  test('responses: declared statuses, default descriptions, and a 200 when none succeed', async () => {
    const { doc } = await appDocument();
    const find = op(doc, 'get', '/users/{id}');

    expect(response(find, '404')).toEqual({ description: 'Not Found' });
    expect(response(op(doc, 'post', '/users'), '201').description).toBe('Created');
    expect(Object.keys(op(doc, 'delete', '/users/{id}').responses)).toEqual(['204']);
    expect(op(doc, 'put', '/users/{id}').responses).toEqual({ '200': { description: 'OK' } });
  });

  test('class-level responses apply to every route; a method can override a status', async () => {
    @Controller('/r')
    @ApiResponse({ status: 500, description: 'Boom' })
    @ApiResponse({ status: 'default', schema: { type: 'object' } })
    class R {
      @Get('/a')
      a() {}
      @Get('/b')
      @ApiResponse({
        status: 500,
        description: 'Specific',
        headers: { 'x-id': { schema: { type: 'string' } } },
      })
      @ApiOkResponse({ contentType: 'text/plain', schema: { type: 'string' }, example: 'hi' })
      b() {}
    }
    @Module({ controllers: [R] })
    class RModule {}
    const doc = createDocument(await Bunavel.create(RModule));
    const a = op(doc, 'get', '/r/a');

    expect(a.responses).toEqual({
      '500': { description: 'Boom' },
      default: {
        description: 'Default response',
        content: { 'application/json': { schema: { type: 'object' } } },
      },
    });
    const b = op(doc, 'get', '/r/b');

    expect(response(b, '500')).toEqual({
      description: 'Specific',
      headers: { 'x-id': { schema: { type: 'string' } } },
    });
    expect(response(b, '200').content).toEqual({
      'text/plain': { schema: { type: 'string' }, example: 'hi' },
    });
  });

  test('@ApiBody, @ApiParam, @ApiQuery and @ApiHeader describe or add parameters', async () => {
    @Controller('/p')
    class P {
      @Post('/:id', { query: z.object({ q: z.string() }) })
      @ApiParam({ name: 'id', description: 'The id', type: z.uuid() })
      @ApiQuery({ name: 'q', description: 'Search', required: false })
      @ApiQuery({ name: 'extra', type: z.coerce.number() })
      @ApiHeader({ name: 'x-api-key', required: true, description: 'Key' })
      @ApiBody({
        description: 'An upload',
        contentType: ['multipart/form-data'],
        schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
      })
      upload() {}

      @Get('/:id/bad')
      @ApiParam({ name: 'nope' })
      bad() {}
    }
    @Module({ controllers: [P] })
    class PModule {}
    captureWarnings();
    const doc = createDocument(await Bunavel.create(PModule));
    const o = op(doc, 'post', '/p/{id}');

    expect(params(o)).toEqual([
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: expect.objectContaining({ type: 'string', format: 'uuid' }),
        description: 'The id',
      },
      {
        name: 'q',
        in: 'query',
        required: false,
        schema: { type: 'string' },
        description: 'Search',
      },
      // Decorators apply bottom-up, so added parameters follow that order.
      {
        name: 'x-api-key',
        in: 'header',
        required: true,
        schema: { type: 'string' },
        description: 'Key',
      },
      { name: 'extra', in: 'query', schema: { type: 'number' } },
    ]);
    expect(body(o)).toEqual({
      description: 'An upload',
      required: true,
      content: {
        'multipart/form-data': {
          schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
        },
      },
    });
    expect(warnings.join()).toContain("@ApiParam('nope') isn't a parameter of the path");
    expect(params(op(doc, 'get', '/p/{id}/bad')).map((p) => p.name)).toEqual(['id']);
  });

  test('operationIdFactory, and duplicate ids are made unique', async () => {
    @Controller('/a')
    class A {
      @Get('/')
      list() {}
    }
    @Controller('/b')
    class B {
      @Get('/')
      list() {}
    }
    @Module({ controllers: [A, B] })
    class ABModule {}
    const doc = createDocument(await Bunavel.create(ABModule), {
      operationIdFactory: (_controller, handler) => handler,
    });

    expect(op(doc, 'get', '/a').operationId).toBe('list');
    expect(op(doc, 'get', '/b').operationId).toBe('list_2');
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('info, servers, tags, extra paths and components are merged in', async () => {
    const { doc } = await appDocument({
      info: { title: 'Cats', version: '2.0.0', description: 'Cat API' },
      servers: [{ url: 'https://api.example.com' }],
      tags: [{ name: 'Users', description: 'People' }],
      paths: {
        '/legacy/ping': {
          get: { summary: 'Mounted handler', responses: { '200': { description: 'pong' } } },
        },
      },
      components: { schemas: { Extra: { type: 'string' } } },
      externalDocs: { url: 'https://example.com/docs' },
    });

    expect(doc.info).toEqual({ title: 'Cats', version: '2.0.0', description: 'Cat API' });
    expect(doc.servers).toEqual([{ url: 'https://api.example.com' }]);
    expect(doc.tags![0]).toEqual({ name: 'Users', description: 'People' });
    expect(op(doc, 'get', '/legacy/ping').summary).toBe('Mounted handler');
    expect(doc.components!.schemas!.Extra).toEqual({ type: 'string' });
    expect(doc.externalDocs).toEqual({ url: 'https://example.com/docs' });
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('validation routes document a 400 with the issues shape', async () => {
    const { doc } = await appDocument();

    expect(op(doc, 'post', '/users').responses['400']).toEqual({
      $ref: '#/components/responses/ValidationError',
    });
    expect(op(doc, 'put', '/users/{id}').responses['400']).toBeUndefined();
    const res = doc.components!.responses!.ValidationError as ResponseObject;

    expect(res.description).toBe('Bad Request');
    const schema = doc.components!.schemas!.ValidationError as JsonSchema;

    expect(Object.keys(schema.properties as object)).toEqual(['statusCode', 'message', 'issues']);
  });

  test('errorResponses: false leaves them out', async () => {
    const { doc } = await appDocument({ errorResponses: false });

    expect(op(doc, 'post', '/users').responses['400']).toBeUndefined();
    expect(doc.components?.responses).toBeUndefined();
  });

  test('the whole document is well-formed OpenAPI 3.1', async () => {
    const { doc } = await appDocument();

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toEqual({ title: 'API', version: '1.0.0' });
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('the validator catches broken documents', () => {
    const broken: OpenApiDocument = {
      openapi: '3.0.3',
      info: { title: 'x', version: '1' },
      paths: {
        '/a/{id}': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: { 'application/json': { schema: { $ref: '#/$defs/X' } } },
              },
            },
          },
        },
      },
    };

    expect(validateOpenApi31(broken)).toEqual([
      'openapi: 3.0.3',
      'GET /a/{id}: {id} has no path parameter',
      'unresolved $ref #/$defs/X',
    ]);
  });
});

describe('security', () => {
  class Deny implements CanActivate {
    canActivate() {
      return false;
    }
  }

  @Controller('/sec')
  class Sec {
    @Get('/open')
    open() {}

    @Get('/me')
    @UseGuards(AuthGuard)
    me() {}

    @Get('/public')
    @UseGuards(AuthGuard)
    @Public()
    pub() {}

    @Get('/admin')
    @Roles('admin')
    admin() {}

    @Get('/token')
    @ApiBearerAuth()
    token() {}

    @Get('/either')
    @UseGuards(Deny)
    @ApiCookieAuth()
    @ApiSecurity('apiKey', ['read'])
    either() {}
  }

  @Module({ imports: [AuthModule.forRoot({ authenticate: () => null })], controllers: [Sec] })
  class SecModule {}

  const options = {
    securitySchemes: {
      session: { type: 'apiKey', in: 'cookie', name: 'sid' },
      cookie: { type: 'apiKey', in: 'cookie', name: 'session' },
      apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
    },
    security: [{ session: [] }],
  } satisfies OpenApiDocumentOptions;

  test('guarded routes get the default requirement; open and @Public() routes none', async () => {
    const doc = createDocument(await Bunavel.create(SecModule), options);

    expect(op(doc, 'get', '/sec/open').security).toBeUndefined();
    expect(op(doc, 'get', '/sec/me').security).toEqual([{ session: [] }]);
    expect(op(doc, 'get', '/sec/admin').security).toEqual([{ session: [] }]);
    expect(op(doc, 'get', '/sec/public').security).toBeUndefined();
    // No document-level requirement: it would also cover the open routes.
    expect(doc.security).toBeUndefined();
  });

  test('declared requirements win; several are alternatives; @ApiBearerAuth defines its scheme', async () => {
    const doc = createDocument(await Bunavel.create(SecModule), options);

    expect(op(doc, 'get', '/sec/token').security).toEqual([{ bearer: [] }]);
    expect(op(doc, 'get', '/sec/either').security).toEqual(
      expect.arrayContaining([{ cookie: [] }, { apiKey: ['read'] }]),
    );
    expect(doc.components!.securitySchemes!.bearer).toEqual({ type: 'http', scheme: 'bearer' });
    expect(doc.components!.securitySchemes!.session).toEqual(options.securitySchemes.session);
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('guards document 403, security requirements 401', async () => {
    const doc = createDocument(await Bunavel.create(SecModule), options);
    const codes = (path: string) => Object.keys(op(doc, 'get', path).responses).sort();

    expect(codes('/sec/open')).toEqual(['200']);
    expect(codes('/sec/me')).toEqual(['200', '401', '403']);
    expect(codes('/sec/public')).toEqual(['200']);
    expect(codes('/sec/token')).toEqual(['200', '401']);
    expect(op(doc, 'get', '/sec/me').responses['401']).toEqual({
      $ref: '#/components/responses/Unauthorized',
    });
    expect(doc.components!.schemas!.HttpError).toBeDefined();
  });

  test('global guards count, and an undefined scheme is warned about', async () => {
    captureWarnings();
    const app = await Bunavel.create(SecModule);

    app.useGlobalGuards(AuthGuard);
    const doc = createDocument(app, { security: [{ missing: [] }] });

    expect(op(doc, 'get', '/sec/open').security).toEqual([{ missing: [] }]);
    expect(warnings.join()).toContain("security scheme 'missing' is used but not defined");
  });
});

describe('serving', () => {
  test('setup serves the JSON document and a Scalar docs page, neither in the spec', async () => {
    const app = await Bunavel.create(AppModule);
    const handle = OpenApiModule.setup(app, { info: { title: 'Cats <API>', version: '1' } });
    const res = await app.handle('/openapi.json');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const served = (await res.json()) as OpenApiDocument;

    expect(served).toEqual(JSON.parse(JSON.stringify(handle.document())));
    expect(served.info.title).toBe('Cats <API>');
    expect(Object.keys(served.paths)).not.toContain('/openapi.json');
    expect(Object.keys(served.paths)).not.toContain('/docs');
    expect(validateOpenApi31(served)).toEqual([]);

    const page = await app.handle('/docs');

    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();

    expect(html).toContain('<title>Cats &#60;API&#62;</title>');
    expect(html).toContain('https://cdn.jsdelivr.net/npm/@scalar/api-reference@1');
    expect(html).toContain(`Scalar.createApiReference('#app', { url: "/openapi.json" })`);
  });

  test('only GET/HEAD on the exact paths', async () => {
    const app = await Bunavel.create(AppModule);

    OpenApiModule.setup(app);
    expect((await app.handle('/openapi.json', { method: 'POST' })).status).toBe(405);
    expect((await app.handle('/openapi.json/x')).status).toBe(404);
    expect((await app.handle('/docs/x')).status).toBe(404);
    const head = await app.handle('/openapi.json', { method: 'HEAD' });

    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  test('Swagger UI, custom paths and URLs, and transform', async () => {
    const app = await Bunavel.create(AppModule);

    OpenApiModule.setup(app, {
      path: '/api/spec.json',
      docs: {
        path: '/api/docs/',
        ui: 'swagger-ui',
        title: 'Docs',
        specUrl: '/prefix/api/spec.json',
      },
      transform: (doc) => ({ ...doc, info: { ...doc.info, version: '9' } }),
    });
    const served = (await (await app.handle('/api/spec.json')).json()) as OpenApiDocument;

    expect(served.info.version).toBe('9');
    const html = await (await app.handle('/api/docs')).text();

    expect(html).toContain('https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js');
    expect(html).toContain('https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css');
    expect(html).toContain(
      `SwaggerUIBundle({ url: "/prefix/api/spec.json", dom_id: '#swagger-ui' })`,
    );
    expect((await app.handle('/openapi.json')).status).toBe(404);
  });

  test('the spec URL is escaped for the inline script', async () => {
    const app = await Bunavel.create(AppModule);

    OpenApiModule.setup(app, { docs: { specUrl: '/x</script><script>alert(1)//' } });
    const html = await (await app.handle('/docs')).text();

    expect(html).not.toContain('</script><script>alert');
    expect(html).toContain('\\u003c/script>');
  });

  test('docs: false serves only the JSON', async () => {
    const app = await Bunavel.create(AppModule);

    OpenApiModule.setup(app, { docs: false });
    expect((await app.handle('/openapi.json')).status).toBe(200);
    expect((await app.handle('/docs')).status).toBe(404);
  });

  test('misuse fails loudly', async () => {
    const app = await Bunavel.create(AppModule);

    expect(() => OpenApiModule.setup(app, { path: 'openapi.json' })).toThrow(/invalid path/);
    expect(() => OpenApiModule.setup(app, { path: '/' })).toThrow(/invalid path/);
    expect(() => OpenApiModule.setup(app, { path: '/x', docs: { path: '/x' } })).toThrow(/share/);
    await app.init();
    expect(() => OpenApiModule.setup(app)).toThrow(/before listen\(\), init\(\) or handle\(\)/);
  });

  test('app.use() middleware runs on the served document (CORS, say)', async () => {
    const app = await Bunavel.create(AppModule);

    app.use(async (_ctx, next) => {
      const res = await next();

      res.headers.set('access-control-allow-origin', '*');

      return res;
    });
    OpenApiModule.setup(app);
    const res = await app.handle('/openapi.json');

    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  test('served by a real Bun server', async () => {
    const app = await Bunavel.create(AppModule);

    OpenApiModule.setup(app);
    const server = await listenLocal(app);

    try {
      const res = await fetch(new URL('/openapi.json', server.url));

      expect(res.status).toBe(200);
      const doc = (await res.json()) as OpenApiDocument;

      expect(doc.paths['/users/{id}']).toBeDefined();
      expect((await fetch(new URL('/docs', server.url))).status).toBe(200);
    } finally {
      await app.close();
    }
  });

  test('the document can be written to a file for SDK generation', async () => {
    const { doc } = await appDocument();
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-openapi-out-'));

    dirs.push(dir);
    const file = join(dir, 'openapi.json');

    await Bun.write(file, JSON.stringify(doc, null, 2));
    const back = (await Bun.file(file).json()) as OpenApiDocument;

    expect(back).toEqual(JSON.parse(JSON.stringify(doc)));
    const refs = collectRefs(back) as string[];

    expect(refs.every((r) => r.startsWith('#/components/'))).toBe(true);
    const ref: ReferenceObject = { $ref: refs[0]! };

    expect(resolvePointer(back, ref.$ref)).toBeDefined();
  });
});

describe('edge cases', () => {
  type Tree = { name: string; kids: Tree[] };
  const NodeSchema: z.ZodType<Tree> = z
    .object({
      name: z.string().default('x'),
      get kids() {
        return z.array(NodeSchema);
      },
    })
    .meta({ id: 'Node' });

  test('a recursive named schema used many times is one component per shape', async () => {
    @Controller('/nodes')
    class Nodes {
      @Post('/', { body: NodeSchema })
      @ApiOkResponse({ type: NodeSchema })
      a() {}
      @Get('/b')
      @ApiOkResponse({ type: NodeSchema })
      b() {}
      @Get('/c')
      @ApiOkResponse({ type: NodeSchema, isArray: true })
      c() {}
    }
    const many: Function[] = [Nodes];

    for (let i = 0; i < 150; i++) {
      @Controller(`/many${i}`)
      class Many {
        @Get('/')
        @ApiOkResponse({ type: NodeSchema })
        get() {}
      }
      many.push(Many);
    }

    @Module({ controllers: many as never[] })
    class NodesModule {}
    const doc = createDocument(await Bunavel.create(NodesModule));

    expect(Object.keys(doc.components!.schemas!).filter((n) => n.startsWith('Node'))).toEqual([
      'Node',
      'NodeOutput',
    ]);
    const output = doc.components!.schemas!.NodeOutput as { properties: { kids: unknown } };

    expect(output.properties.kids).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/NodeOutput' },
    });
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test("a def that points back at the converted schema's root ('#') resolves", async () => {
    const Named: z.ZodType = z
      .object({
        get parent() {
          return Root.optional();
        },
      })
      .meta({ id: 'Named' });
    const Root: z.ZodType = z.object({ child: Named });

    @Controller('/root')
    class RootController {
      @Post('/', { body: Root })
      post() {}
    }
    @Module({ controllers: [RootController] })
    class RootModule {}
    const doc = createDocument(await Bunavel.create(RootModule));

    expect(body(op(doc, 'post', '/root')).content['application/json']!.schema).toEqual({
      $ref: '#/components/schemas/RootControllerPostBody',
    });
    expect(doc.components!.schemas!.Named).toEqual({
      type: 'object',
      properties: { parent: { $ref: '#/components/schemas/RootControllerPostBody' } },
    });
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('deeply nested named schemas used as input and output leave no dangling refs', async () => {
    let level: z.ZodType = z.object({ v: z.string().default('x') }).meta({ id: 'L0' });

    for (let i = 1; i <= 12; i++) {
      level = z.object({ next: level, d: z.number().default(1) }).meta({ id: `L${i}` });
    }

    const Top = level;

    @Controller('/deep')
    class Deep {
      @Post('/', { body: Top })
      @ApiOkResponse({ type: Top })
      post() {}
      @Get('/')
      @ApiOkResponse({ type: Top })
      get() {}
    }
    @Module({ controllers: [Deep] })
    class DeepModule {}
    const doc = createDocument(await Bunavel.create(DeepModule));
    const names = Object.keys(doc.components!.schemas!).filter((n) => /^L\d/.test(n));
    const expected = Array.from({ length: 13 }, (_, i) => [`L${i}`, `L${i}Output`]).flat();

    expect(names.sort()).toEqual(expected.sort());
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('a raw schema that already references components is not hoisted', async () => {
    @Controller('/raw')
    class Raw {
      @Get('/')
      @ApiOkResponse({ schema: { type: 'array', items: { $ref: '#/components/schemas/Extra' } } })
      get() {}
    }
    @Module({ controllers: [Raw] })
    class RawModule {}
    const doc = createDocument(await Bunavel.create(RawModule), {
      components: { schemas: { Extra: { type: 'string' } } },
    });

    expect(response(op(doc, 'get', '/raw'), '200').content!['application/json']!.schema).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/Extra' },
    });
    expect(Object.keys(doc.components!.schemas!)).toEqual(['Extra']);
  });

  test('header parameters match case-insensitively; @ApiHeader(Authorization) is ignored', async () => {
    @Controller('/h')
    class H {
      @Post('/', { headers: z.object({ 'x-api-key': z.string() }) })
      @ApiHeader({ name: 'X-Api-Key', description: 'Key' })
      @ApiHeader({ name: 'Authorization', description: 'Token' })
      post() {}
    }
    @Module({ controllers: [H] })
    class HModule {}
    captureWarnings();
    const doc = createDocument(await Bunavel.create(HModule));

    expect(params(op(doc, 'post', '/h'))).toEqual([
      {
        name: 'x-api-key',
        in: 'header',
        required: true,
        schema: { type: 'string' },
        description: 'Key',
      },
    ]);
    expect(warnings.join()).toContain("@ApiHeader('Authorization') is ignored");
  });

  test('an unconvertible query or headers schema lists nothing, with one warning each', async () => {
    @Controller('/dt')
    class Dt {
      @Get('/', {
        query: z.object({ at: z.date(), n: z.coerce.number().optional() }),
        headers: z.object({ when: z.date() }),
      })
      get() {}
    }
    @Module({ controllers: [Dt] })
    class DtModule {}
    captureWarnings();
    const doc = createDocument(await Bunavel.create(DtModule));

    expect(op(doc, 'get', '/dt').parameters).toBeUndefined();
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('GET /dt query: zod could not describe the input');
    expect(warnings[0]).toContain("so its parameters aren't listed");
    expect(warnings[1]).toContain('GET /dt headers:');
  });

  test('@Public() routes drop class-level requirements and the automatic 401/403', async () => {
    @Controller('/pub')
    @ApiBearerAuth()
    @UseGuards(AuthGuard)
    class Pub {
      @Get('/open')
      @Public()
      open() {}
      @Get('/token')
      @Public()
      @ApiSecurity('apiKey')
      token() {}
      @Get('/closed')
      closed() {}
    }
    @Module({ imports: [AuthModule.forRoot({ authenticate: () => null })], controllers: [Pub] })
    class PubModule {}
    const doc = createDocument(await Bunavel.create(PubModule), {
      securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' } },
    });
    const open = op(doc, 'get', '/pub/open');

    expect(open.security).toBeUndefined();
    expect(Object.keys(open.responses)).toEqual(['200']);
    const token = op(doc, 'get', '/pub/token');

    expect(token.security).toEqual([{ apiKey: [] }]);
    expect(Object.keys(token.responses).sort()).toEqual(['200', '401']);
    const closed = op(doc, 'get', '/pub/closed');

    expect(closed.security).toEqual([{ bearer: [] }]);
    expect(Object.keys(closed.responses).sort()).toEqual(['200', '401', '403']);
  });

  test('equivalent path templates share one path, with the first route’s names', async () => {
    @Controller('/p')
    class P {
      @Get('/:id', { params: z.object({ id: z.string().describe('first') }) })
      get() {}
      @Post('/:pid', { params: z.object({ pid: z.string().describe('second') }) })
      @ApiParam({ name: 'pid', example: 'abc' })
      post() {}
    }
    @Module({ controllers: [P] })
    class PModule {}
    const doc = createDocument(await Bunavel.create(PModule));

    expect(Object.keys(doc.paths)).toEqual(['/p/{id}']);
    expect(params(op(doc, 'post', '/p/{id}'))).toEqual([
      {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string', description: 'second' },
        description: 'second',
        example: 'abc',
      },
    ]);
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('routeDefinitions() carries gateway metadata', async () => {
    @WebSocketGateway('/live')
    @SetMetadata('role', 'admin')
    @Public()
    class Live {}
    @Module({ providers: [Live] })
    class LiveModule {}
    const app = await Bunavel.create(LiveModule);
    const gateway = app.routeDefinitions().find((d) => d.kind === 'gateway')!;

    expect(gateway.metadata.get('role')).toBe('admin');
    expect(gateway.metadata.get(Symbol.for('bunavel:auth:public'))).toBe(true);
  });

  test('a :param and a * route on the same method are both documented', async () => {
    @Controller('/f')
    class F {
      @Get('/:name')
      one() {}
      @Get('/*')
      rest() {}
      @Post('/*')
      post() {}
    }
    @Controller('/g')
    class G {
      @Get('/:name')
      one() {}
      @Get('/*name')
      rest() {}
    }
    @Module({ controllers: [F, G] })
    class FModule {}
    const doc = createDocument(await Bunavel.create(FModule));

    expect(op(doc, 'get', '/f/{name}').operationId).toBe('F_one');
    expect(op(doc, 'get', '/f/{wildcard}').operationId).toBe('F_rest');
    expect(op(doc, 'post', '/f/{wildcard}').operationId).toBe('F_post');
    // '/g/:name' and '/g/*name' both convert to '/g/{name}': the second is renamed.
    expect(op(doc, 'get', '/g/{name}').operationId).toBe('G_one');
    const rest = op(doc, 'get', '/g/{name_}');

    expect(rest.operationId).toBe('G_rest');
    expect(params(rest).map((p) => p.name)).toEqual(['name_']);
    expect(validateOpenApi31(doc)).toEqual([]);
  });

  test('equivalent templates with the method already taken keep their own path, with a warning', async () => {
    @Controller('/e')
    class E {
      @Get('/:id')
      a() {}
      @Post('/:pid')
      b() {}
      @Post('/:other/x')
      c() {}
    }
    @Controller('/e')
    class E2 {
      @Delete('/:id')
      d() {}
      @Get('/:slug')
      e() {}
    }
    @Module({ controllers: [E, E2] })
    class EModule {}
    captureWarnings();
    const doc = createDocument(await Bunavel.create(EModule));

    expect(Object.keys(doc.paths['/e/{id}']!).sort()).toEqual(['delete', 'get', 'post']);
    expect(op(doc, 'get', '/e/{id}').operationId).toBe('E_a');
    // GET is taken on '/e/{id}', so GET /e/:slug keeps its own (equivalent) template.
    expect(op(doc, 'get', '/e/{slug}').operationId).toBe('E2_e');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("GET /e/:slug: '/e/{slug}' is equivalent to '/e/{id}'");
  });

  test('exact mounts serve the path and path/ only; the rest is the app’s', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunavel-openapi-static-'));

    dirs.push(dir);
    await Bun.write(join(dir, 'docs', 'guide.txt'), 'guide');
    const app = await Bunavel.create(AppModule);

    app.useStaticAssets(dir);
    app.mount('/x', () => new Response('x'), { exact: true });
    OpenApiModule.setup(app);
    expect(await (await app.handle('/x')).text()).toBe('x');
    expect(await (await app.handle('/x/')).text()).toBe('x');
    expect((await app.handle('/x/y')).status).toBe(404);
    const slash = await app.handle('/docs/');

    expect(slash.status).toBe(200);
    expect(slash.headers.get('content-type')).toBe('text/html; charset=utf-8');
    // Root static files under the docs path are still served; unknown paths get the app's 404.
    expect(await (await app.handle('/docs/guide.txt')).text()).toBe('guide');
    const missing = await app.handle('/docs/nope');

    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ statusCode: 404, message: 'Not Found' });
    expect(
      app
        .routeList()
        .filter((r) => r.path.startsWith('/docs'))
        .map((r) => r.path),
    ).toEqual(['/docs', '/docs/']);
  });

  test('paths the URL parser would rewrite are refused', async () => {
    const app = await Bunavel.create(AppModule);

    for (const path of ['/my docs', '/a/../b', '/a/./b', '/café', '/a%zz']) {
      expect(() => OpenApiModule.setup(app, { docs: { path } })).toThrow(/invalid docs path/);
    }
  });
});

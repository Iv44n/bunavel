// OpenAPI documents response bodies from route `response` schemas and @Serialize(), by status,
// and agrees with @ApiResponse(): a decorator's own schema wins (with a warning if it differs).
import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test';
import { z } from 'zod';
import { Bunavel, Controller, Get, Module, Post, Serialize, Sse } from 'bunavel';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiResponse,
  createDocument,
  type OpenApiDocument,
  type ResponseObject,
} from 'bunavel/openapi';

const User = z.object({ id: z.number(), name: z.string() }).meta({ id: 'User' });
const Created = z.object({ id: z.number() }).meta({ id: 'Created' });
const Gone = z.object({ reason: z.string() }).meta({ id: 'Gone' });
const Other = z.object({ other: z.boolean() });

@Controller('users')
class UsersController {
  @Get('/one', { response: User })
  one() {}

  @Post('/many', { response: { 201: Created, 410: Gone } })
  many() {}

  @Post('/described', { response: User })
  @ApiCreatedResponse({ description: 'Made it', example: { id: 1, name: 'Ada' } })
  described() {}

  @Get('/same', { response: User })
  @ApiOkResponse({ type: User })
  same() {}

  @Get('/differs', { response: User })
  @ApiResponse({ status: 200, type: Other })
  differs() {}

  @Get('/plain')
  plain() {}
}

@Controller('serialized')
@Serialize(User)
class SerializedController {
  @Get('/')
  one() {}

  @Get('/route-wins', { response: Created })
  routeWins() {}

  // The controller's User runs last, so it is what is sent and documented.
  @Get('/nested')
  @Serialize(Created)
  nested() {}

  // Two on the method: the one nearest the method is outermost (sent and documented).
  @Get('/stacked')
  @Serialize(Created)
  @Serialize(Gone)
  stacked() {}

  @Sse('/events')
  async *events() {}
}

@Controller('method-only')
class MethodOnlyController {
  @Get('/stacked')
  @Serialize(Created)
  @Serialize(Gone)
  stacked() {}
}

// A controller-wide 200 with its own schema, replaced on the method by one without a schema.
@Controller('replaced')
@ApiOkResponse({ type: Other })
class ReplacedController {
  @Get('/', { response: User })
  @ApiOkResponse({ description: 'Mine' })
  one() {}
}

@Module({
  controllers: [UsersController, SerializedController, MethodOnlyController, ReplacedController],
})
class AppModule {}

let warnings: string[];
let warnSpy: Mock<typeof console.warn>;

beforeEach(() => {
  warnings = [];
  warnSpy = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    warnings.push(args.join(' '));
  });
});

afterEach(() => warnSpy.mockRestore());

const document = async (): Promise<OpenApiDocument> =>
  createDocument(await Bunavel.create(AppModule));

const response = (doc: OpenApiDocument, path: string, method: 'get' | 'post', code: string) =>
  doc.paths[path]![method]!.responses[code] as ResponseObject | undefined;

const schemaOf = (res: ResponseObject | undefined) => res?.content?.['application/json']?.schema;

describe('response bodies', () => {
  test('a single schema documents 200, described as its output', async () => {
    const doc = await document();

    expect(schemaOf(response(doc, '/users/one', 'get', '200'))).toEqual({
      $ref: '#/components/schemas/User',
    });
  });

  test('a map documents each status', async () => {
    const doc = await document();

    expect(schemaOf(response(doc, '/users/many', 'post', '201'))).toEqual({
      $ref: '#/components/schemas/Created',
    });
    expect(schemaOf(response(doc, '/users/many', 'post', '410'))).toEqual({
      $ref: '#/components/schemas/Gone',
    });
    expect(response(doc, '/users/many', 'post', '200')).toBeUndefined();
  });

  test('a decorator without a schema picks the status and keeps its parts', async () => {
    const doc = await document();
    const res = response(doc, '/users/described', 'post', '201')!;

    expect(res.description).toBe('Made it');
    expect(res.content!['application/json']!.example).toEqual({ id: 1, name: 'Ada' });
    expect(schemaOf(res)).toEqual({ $ref: '#/components/schemas/User' });
    expect(response(doc, '/users/described', 'post', '200')).toBeUndefined();
  });

  test("a decorator's own schema wins; a different one is warned about", async () => {
    const doc = await document();

    expect(schemaOf(response(doc, '/users/same', 'get', '200'))).toEqual({
      $ref: '#/components/schemas/User',
    });
    expect(warnings.filter((w) => w.includes('/users/same'))).toEqual([]);

    expect(schemaOf(response(doc, '/users/differs', 'get', '200'))).not.toEqual({
      $ref: '#/components/schemas/User',
    });
    expect(warnings.some((w) => w.includes('GET /users/differs'))).toBe(true);
  });

  test('a route without one documents a bare 200', async () => {
    const doc = await document();

    expect(response(doc, '/users/plain', 'get', '200')).toEqual({ description: 'OK' });
  });

  test("@Serialize() is documented; a route's response schema wins over it", async () => {
    const doc = await document();

    expect(schemaOf(response(doc, '/serialized', 'get', '200'))).toEqual({
      $ref: '#/components/schemas/User',
    });
    expect(schemaOf(response(doc, '/serialized/route-wins', 'get', '200'))).toEqual({
      $ref: '#/components/schemas/Created',
    });
  });

  test("with @Serialize() on the controller and the method, the controller's is documented", async () => {
    const doc = await document();

    expect(schemaOf(response(doc, '/serialized/nested', 'get', '200'))).toEqual({
      $ref: '#/components/schemas/User',
    });
    expect(schemaOf(response(doc, '/serialized/stacked', 'get', '200'))).toEqual({
      $ref: '#/components/schemas/User',
    });
  });

  test('two on one method: the outermost (nearest the method) is documented', async () => {
    const doc = await document();

    expect(schemaOf(response(doc, '/method-only/stacked', 'get', '200'))).toEqual({
      $ref: '#/components/schemas/Gone',
    });
  });

  test("an @Sse() route under @Serialize() isn't documented as JSON", async () => {
    const doc = await document();

    expect(schemaOf(response(doc, '/serialized/events', 'get', '200'))).toBeUndefined();
  });

  test("a decorator without a schema replaces an earlier one's, so the route's schema shows", async () => {
    const doc = await document();
    const res = response(doc, '/replaced', 'get', '200')!;

    expect(res.description).toBe('Mine');
    expect(schemaOf(res)).toEqual({ $ref: '#/components/schemas/User' });
    expect(warnings.filter((w) => w.includes('/replaced'))).toEqual([]);
  });
});

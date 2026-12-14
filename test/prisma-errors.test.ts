// prismaErrors(): Prisma's known request errors answer like the built-in database mapping.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { Bunavel, Controller, Get, Module, inject, type Application, type Context } from 'bunavel';
import {
  classifyPrismaError,
  getPrismaToken,
  PrismaModule,
  prismaErrors,
  type PrismaErrorKind,
} from 'bunavel/prisma';
import {
  createPrismaTables,
  dropPrismaTables,
  Prisma,
  PrismaClient,
} from './fixtures/prisma/client';

const PG_URL = process.env.TEST_PG_URL;

function known(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError(`failed with ${code}`, {
    code,
    clientVersion: 'test',
    meta,
  });
}

/** A P2003 as the driver adapter reports it. */
function foreignKey(originalCode: string, originalMessage = '') {
  return known('P2003', { driverAdapterError: { cause: { originalCode, originalMessage } } });
}

describe('classifyPrismaError()', () => {
  test('P-codes get the kinds of the database mapping, plus notFound', () => {
    const cases: Array<[unknown, PrismaErrorKind | undefined]> = [
      [known('P2002'), 'unique'],
      [known('P2025'), 'notFound'],
      [known('P2011'), 'notNull'],
      [known('P2004'), 'check'],
      [known('P2000'), 'invalidValue'],
      [known('P2023'), 'invalidValue'],
      [known('P2014'), 'foreignKey'],
      [known('P2003'), 'foreignKey'],
      [known('P2001'), 'notFound'],
      [known('P2015'), 'missingReference'],
      [known('P2018'), 'missingReference'],
      [known('P2033'), 'invalidValue'],
      [known('P2034'), 'conflict'],
      [known('P1001'), undefined],
      [new Error('P2002'), undefined],
      [Object.assign(new Error('x'), { code: 'P2002' }), undefined],
    ];

    for (const [error, kind] of cases) expect(classifyPrismaError(error)).toBe(kind);
  });

  test('P2003 is missingReference when the database says the referenced row is missing', () => {
    const insert = 'insert or update on table "lines" violates foreign key constraint "fk"';
    const remove = 'update or delete on table "orders" violates foreign key constraint "fk"';

    expect(classifyPrismaError(foreignKey('23503', insert))).toBe('missingReference');
    expect(classifyPrismaError(foreignKey('23503', remove))).toBe('foreignKey');
    expect(classifyPrismaError(foreignKey('1452'))).toBe('missingReference');
    expect(classifyPrismaError(foreignKey('1451'))).toBe('foreignKey');
  });

  test('P2025 is missingReference for a record a nested connect or a relation needs', () => {
    const connect = { modelName: 'Line', model: 'Order', operation: 'a nested connect' };

    expect(classifyPrismaError(known('P2025', connect))).toBe('missingReference');
    expect(
      classifyPrismaError(known('P2025', { neededFor: "inline the relation on 'Line'" })),
    ).toBe('missingReference');
    expect(classifyPrismaError(known('P2025', { operation: 'an update' }))).toBe('notFound');
    expect(classifyPrismaError(known('P2025', { operation: 'a nested disconnect' }))).toBe(
      'missingReference',
    );
    expect(classifyPrismaError(known('P2025', { modelName: 'Order', expectedRows: 2 }))).toBe(
      'missingReference',
    );
    expect(
      classifyPrismaError(known('P2025', { operation: 'a nested update', neededFor: null })),
    ).toBe('notFound');
  });
});

describe('prismaErrors()', () => {
  const ctx = {} as Context;
  const quiet = { onMappedError: () => {} };

  test('statuses and generic messages; P2025 names the model', () => {
    const map = prismaErrors(quiet);

    expect(map(known('P2002'), ctx)?.body).toEqual({ message: 'Already exists' });
    expect(map(known('P2002'), ctx)?.status).toBe(409);
    expect(map(known('P2003'), ctx)?.status).toBe(409);
    expect(map(foreignKey('1452'), ctx)?.status).toBe(422);
    expect(map(known('P2011'), ctx)?.status).toBe(422);
    expect(map(known('P2023'), ctx)?.status).toBe(400);
    expect(map(known('P2034'), ctx)?.body).toEqual({ message: 'Conflicting write, try again' });
    expect(map(known('P2025', { model: 'Line', modelName: 'Order' }), ctx)?.body).toEqual({
      message: 'Line not found',
    });

    const notFound = map(known('P2025', { modelName: 'Cat' }), ctx);

    expect(notFound?.status).toBe(404);
    expect(notFound?.body).toEqual({ message: 'Cat not found' });
    expect(map(known('P2025'), ctx)?.body).toEqual({ message: 'Record not found' });
    expect(map(known('P1001'), ctx)).toBeUndefined();
    expect(map(new Error('other'), ctx)).toBeUndefined();
  });

  test('responses override per kind; expose adds code and meta; the original is the cause', () => {
    const error = known('P2003', { field_name: 'ownerId' });
    const map = prismaErrors({
      ...quiet,
      expose: true,
      responses: { foreignKey: { status: 422 }, notFound: { message: 'Gone' } },
    });
    const mapped = map(error, ctx);

    expect(mapped?.status).toBe(422);
    expect(mapped?.cause).toBe(error);
    expect(mapped?.body).toMatchObject({
      message: 'Conflicts with related records',
      code: 'P2003',
      meta: { field_name: 'ownerId' },
    });
    expect(map(known('P2025', { modelName: 'Cat' }), ctx)?.body).toMatchObject({
      message: 'Gone',
    });
  });

  test('onMappedError gets every mapped error with its kind', () => {
    const seen: string[] = [];
    const map = prismaErrors({
      onMappedError: (_e, mapped, _c, kind) => seen.push(`${kind}:${mapped.status}`),
    });

    map(known('P2002'), ctx);
    map(known('P1001'), ctx);
    expect(seen).toEqual(['unique:409']);
  });
});

describe.skipIf(!PG_URL)('prismaErrors() on Postgres (TEST_PG_URL)', () => {
  let app: Application;

  @Controller('orders')
  class OrdersController {
    private readonly prisma = inject(getPrismaToken<PrismaClient>());

    @Get('duplicate')
    async duplicate() {
      await this.prisma.order.create({ data: { id: 1, item: 'book' } });

      return this.prisma.order.create({ data: { id: 2, item: 'book' } });
    }

    @Get('missing')
    missing() {
      return this.prisma.order.update({ where: { id: 404 }, data: { item: 'pen' } });
    }

    @Get('orphan')
    orphan() {
      return this.prisma.line.create({ data: { orderId: 404, sku: 'x' } });
    }

    @Get('connect')
    connect() {
      return this.prisma.line.create({ data: { sku: 'x', order: { connect: { id: 404 } } } });
    }
  }

  beforeAll(async () => {
    const admin = new SQL(PG_URL!);

    await createPrismaTables(admin);
    await admin.close();

    @Module({
      imports: [PrismaModule.forRoot({ client: PrismaClient, connection: PG_URL! })],
      controllers: [OrdersController],
    })
    class AppModule {}

    app = (await Bunavel.create(AppModule)).mapErrors(prismaErrors({ onMappedError: () => {} }));
  });

  afterAll(async () => {
    await app?.close();
    const admin = new SQL(PG_URL!);

    await dropPrismaTables(admin);
    await admin.close();
  });

  const get = async (path: string) => {
    const res = await app.handle(new Request(`http://app/orders/${path}`));

    return { status: res.status, body: await res.json() };
  };

  test('a unique violation answers 409, not 500', async () => {
    expect(await get('duplicate')).toEqual({
      status: 409,
      body: { statusCode: 409, message: 'Already exists' },
    });
  });

  test('update() of a missing record answers 404 naming the model', async () => {
    expect(await get('missing')).toEqual({
      status: 404,
      body: { statusCode: 404, message: 'Order not found' },
    });
  });

  test('a foreign key to a missing record answers 422', async () => {
    expect(await get('orphan')).toEqual({
      status: 422,
      body: { statusCode: 422, message: 'Related record not found' },
    });
  });

  test('a nested connect to a missing record answers 422, not 404', async () => {
    expect(await get('connect')).toEqual({
      status: 422,
      body: { statusCode: 422, message: 'Related record not found' },
    });
  });
});

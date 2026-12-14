import { expect, test } from 'bun:test';
import {
  BadGatewayException,
  Bunavel,
  Controller,
  Get,
  GoneException,
  HttpException,
  Module,
} from 'bunavel';

test('GoneException (410) and BadGatewayException (502) answer with their status and message', async () => {
  @Controller()
  class C {
    @Get('/gone')
    gone() {
      throw new GoneException();
    }

    @Get('/upstream')
    upstream() {
      throw new BadGatewayException('Payments provider failed', {
        headers: { 'retry-after': '5' },
      });
    }
  }
  @Module({ controllers: [C] })
  class M {}
  const app = await Bunavel.create(M);

  try {
    const gone = await app.handle('/gone');

    expect(gone.status).toBe(410);
    expect(await gone.json()).toEqual({ statusCode: 410, message: 'Gone' });
    const upstream = await app.handle('/upstream');

    expect(upstream.status).toBe(502);
    expect(upstream.headers.get('retry-after')).toBe('5');
    expect(await upstream.json()).toEqual({ statusCode: 502, message: 'Payments provider failed' });
  } finally {
    await app.close();
  }

  const error = new BadGatewayException();

  expect(error).toBeInstanceOf(HttpException);
  expect(error.name).toBe('BadGatewayException');
  expect(error.message).toBe('Bad Gateway');
  expect(new GoneException().name).toBe('GoneException');
});

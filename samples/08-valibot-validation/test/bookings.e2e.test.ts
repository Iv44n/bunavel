import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Test, request, type TestingModule } from 'bunavel/testing';
import * as v from 'valibot';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/app.setup';
import { CreateBookingDto } from '../src/bookings/dto/create-booking.dto';

type Problem = {
  status: number;
  instance: string;
  'invalid-params': { name: string; reason: string }[];
};

const ada = {
  guest: ' Ada ',
  guests: 2,
  checkIn: '2027-01-10',
  checkOut: '2027-01-13',
  contact: { channel: 'email', email: ' Ada@Example.COM' },
};

let app: TestingModule;

beforeEach(async () => {
  app = setupApp(await Test.createTestingModule(AppModule).compile());
});

afterEach(() => app.close());

describe('valibot schemas as route schemas', () => {
  test('the schema is a Standard Schema', () => {
    expect(CreateBookingDto['~standard'].vendor).toBe('valibot');
  });

  test('pipes transform: trimmed, lowercased, defaulted, dates parsed', async () => {
    await request(app)
      .post('/bookings')
      .send(ada)
      .expect(201, {
        id: 1,
        nights: 3,
        guest: 'Ada',
        guests: 2,
        room: 'standard',
        checkIn: '2027-01-10',
        checkOut: '2027-01-13',
        contact: { channel: 'email', email: 'ada@example.com' },
      });
  });

  test('every issue comes back as problem details', async () => {
    const problem = await request(app)
      .post('/bookings')
      .send({
        guest: 'A',
        guests: 9,
        checkIn: '2027-01-13',
        checkOut: '2027-01-10',
        contact: { channel: 'sms', phone: '123' },
      })
      .expect(400)
      .expect('content-type', 'application/problem+json')
      .json<Problem>();

    expect(problem.instance).toBe('/bookings');
    expect(problem['invalid-params']).toEqual([
      { name: 'body.guest', reason: 'Guest name must be at least 2 characters' },
      { name: 'body.guests', reason: 'At most 6 guests' },
      { name: 'body.contact.phone', reason: 'Phone must look like +4915112345678' },
      { name: 'body.checkOut', reason: 'Check-out must be after check-in' },
    ]);
  });

  test('the variant checks the discriminator', async () => {
    const problem = await request(app)
      .post('/bookings')
      .send({ ...ada, contact: { channel: 'fax' } })
      .expect(400)
      .json<Problem>();

    expect(problem['invalid-params'].map((param) => param.name)).toEqual(['body.contact.channel']);
  });

  test('query and params are converted to numbers', async () => {
    await request(app).post('/bookings').send(ada).expect(201);
    await request(app)
      .get('/bookings/1')
      .expect((res) => expect(res.body).toMatchObject({ id: 1, reach: 'ada@example.com' }));
    await request(app).get('/bookings/abc').expect(400);
    await request(app).get('/bookings/2').expect(404);
    await request(app).get('/bookings').query({ room: 'suite' }).expect(200, []);

    const problem = await request(app)
      .get('/bookings')
      .query({ page: '0' })
      .expect(400)
      .json<Problem>();

    expect(problem['invalid-params']).toEqual([
      { name: 'query.page', reason: 'Invalid value: Expected >=1 but received 0' },
    ]);
  });
});

describe('the schema on its own', () => {
  test('the same schema validates outside HTTP', () => {
    const result = v.safeParse(CreateBookingDto, { ...ada, checkOut: '2027-01-09' });

    expect(result.success).toBe(false);
  });
});

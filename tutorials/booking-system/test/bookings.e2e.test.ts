import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Sql } from 'bunavel/sql';
import { request } from 'bunavel/testing';
import {
  PG_URL,
  STAFF,
  dateIn,
  login,
  newCustomer,
  newResource,
  startApp,
  type TestApp,
} from './support/app';

type Slot = { startsAt: string; localStartsAt: string };
type Booking = {
  id: number;
  status: string;
  startsAt: string;
  endsAt: string;
  localStartsAt: string;
  timeZone: string;
};

describe.skipIf(!PG_URL)('bookings (TEST_PG_URL)', () => {
  let t: TestApp;
  let staff: string;

  beforeAll(async () => {
    t = await startApp('bookings');
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  afterAll(() => t?.close());

  /** A new resource and the free slots of a day five days from now. */
  async function resourceWithSlots(timeZone = 'Europe/Berlin') {
    const resource = await newResource(t.app, staff, { timeZone });
    const date = dateIn(5, timeZone);
    const { slots } = await request(t.app)
      .get(`/resources/${resource.id}/slots`)
      .query({ date })
      .json<{ slots: Slot[] }>();

    return { resource, date, slots };
  }

  const book = (auth: string, resourceId: number, startsAt: string) =>
    request(t.app).post('/bookings').set('authorization', auth).send({ resourceId, startsAt });

  test('books a free slot, which then leaves the free list', async () => {
    const customer = await newCustomer(t.app);
    const { resource, date, slots } = await resourceWithSlots();
    const booking = await book(customer, resource.id, slots[0]!.startsAt)
      .expect(201)
      .json<Booking>();

    expect(booking).toMatchObject({
      status: 'confirmed',
      startsAt: slots[0]!.startsAt,
      timeZone: 'Europe/Berlin',
    });
    expect(booking.localStartsAt).toStartWith(`${date}T09:00:00+0`);

    const after = await request(t.app)
      .get(`/resources/${resource.id}/slots`)
      .query({ date })
      .json<{ slots: Slot[] }>();

    expect(after.slots.map((s) => s.startsAt)).toEqual(slots.slice(1).map((s) => s.startsAt));
  });

  test('the same instant written with another offset is the same slot', async () => {
    const { resource, slots } = await resourceWithSlots();
    const [first, second] = [await newCustomer(t.app), await newCustomer(t.app)];

    await book(first, resource.id, slots[0]!.localStartsAt).expect(201); // +01:00 or +02:00
    await book(second, resource.id, slots[0]!.startsAt).expect(409); // the same instant in UTC
  });

  test('refuses times that are not the start of a slot', async () => {
    const customer = await newCustomer(t.app);
    const { resource, date } = await resourceWithSlots('UTC');

    await book(customer, resource.id, `${date}T09:30:00Z`).expect(422); // mid-slot
    await book(customer, resource.id, `${date}T12:00:00Z`).expect(422); // closing time
    await book(customer, resource.id, `${date}T08:00:00Z`).expect(422); // before opening
    await book(customer, resource.id, `${dateIn(-1, 'UTC')}T09:00:00Z`).expect(422); // the past
    await book(customer, resource.id, `${dateIn(500, 'UTC')}T09:00:00Z`).expect(422); // too far
    await book(customer, resource.id, `${date}T09:00:00`).expect(400); // no offset: ambiguous
  });

  test('concurrent requests for one slot make exactly one booking', async () => {
    const { resource, slots } = await resourceWithSlots();
    const customers = await Promise.all(Array.from({ length: 8 }, () => newCustomer(t.app)));

    // Open the pool's connections first, so the eight requests really run side by side.
    await Promise.all(customers.map(() => t.app.get(Sql)`select pg_sleep(0.05)`));
    const statuses = await Promise.all(
      customers.map((c) => book(c, resource.id, slots[1]!.startsAt).then((r) => r.status)),
    );

    expect(statuses.sort()).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);

    const [row] = await t.app.get(Sql)<{ n: number }[]>`
      select count(*)::int as n from bookings
      where resource_id = ${resource.id} and status = 'confirmed'`;

    expect(row!.n).toBe(1);
  });

  test('a booking waits for another booking of the same resource to commit', async () => {
    const { resource, slots } = await resourceWithSlots();
    const customer = await newCustomer(t.app);
    const sql = t.app.get(Sql);
    let resolved = false;
    let pending: Promise<number> | undefined;

    // Play a booking in flight: hold the resource lock, book the slot, then commit.
    await sql.begin(async (tx) => {
      await tx`select id from resources where id = ${resource.id} for update`;
      pending = book(customer, resource.id, slots[0]!.startsAt).then((res) => {
        resolved = true;

        return res.status;
      });
      await Bun.sleep(200);
      expect(resolved).toBe(false); // the request is waiting for the lock
      await tx`
        insert into bookings (resource_id, user_id, starts_at, ends_at)
        values (${resource.id}, 1, ${slots[0]!.startsAt}, ${slots[1]!.startsAt})`;
    });

    // Once the lock is released, the request sees the booking and refuses the slot.
    expect(await pending).toBe(409);
  });

  test('the database refuses overlapping bookings even past the service', async () => {
    const { resource, slots } = await resourceWithSlots();
    const customer = await newCustomer(t.app);

    await book(customer, resource.id, slots[0]!.startsAt).expect(201);

    const sql = t.app.get(Sql);
    const start = new Date(slots[0]!.startsAt);
    const insert = sql`
      insert into bookings (resource_id, user_id, starts_at, ends_at)
      values (${resource.id}, 1, ${new Date(start.getTime() + 30 * 60_000)},
              ${new Date(start.getTime() + 90 * 60_000)})`;

    await expect(insert.then(() => 'inserted')).rejects.toThrow('bookings_no_overlap');
  });

  test('a customer holds at most five upcoming bookings, even booking at once', async () => {
    const resource = await newResource(t.app, staff, { closesAt: '15:00' }); // six slots
    const date = dateIn(6, 'Europe/Berlin');
    const { slots } = await request(t.app)
      .get(`/resources/${resource.id}/slots`)
      .query({ date })
      .json<{ slots: Slot[] }>();
    const customer = await newCustomer(t.app);
    const statuses = await Promise.all(
      slots.map((s) => book(customer, resource.id, s.startsAt).then((r) => r.status)),
    );

    expect(slots).toHaveLength(6);
    expect(statuses.sort()).toEqual([201, 201, 201, 201, 201, 422]);
  });

  test('staff are not limited', async () => {
    const resource = await newResource(t.app, staff, { closesAt: '15:00' });
    const { slots } = await request(t.app)
      .get(`/resources/${resource.id}/slots`)
      .query({ date: dateIn(7, 'Europe/Berlin') })
      .json<{ slots: Slot[] }>();

    for (const s of slots) await book(staff, resource.id, s.startsAt).expect(201);
  });

  test('cancelling frees the slot; only the owner or staff may cancel', async () => {
    const { resource, slots } = await resourceWithSlots();
    const [owner, other] = [await newCustomer(t.app), await newCustomer(t.app)];
    const booking = await book(owner, resource.id, slots[2]!.startsAt).expect(201).json<Booking>();

    await request(t.app).get(`/bookings/${booking.id}`).set('authorization', other).expect(404);
    await request(t.app)
      .post(`/bookings/${booking.id}/cancel`)
      .set('authorization', other)
      .expect(404);

    const cancelled = await request(t.app)
      .post(`/bookings/${booking.id}/cancel`)
      .set('authorization', owner)
      .expect(200)
      .json<Booking>();

    expect(cancelled.status).toBe('cancelled');
    await request(t.app)
      .post(`/bookings/${booking.id}/cancel`)
      .set('authorization', owner)
      .expect(409);
    // The slot is free again, for someone else.
    const rebooked = await book(other, resource.id, slots[2]!.startsAt).expect(201).json<Booking>();

    await request(t.app)
      .post(`/bookings/${rebooked.id}/cancel`)
      .set('authorization', staff)
      .expect(200);
  });

  test('customers list their own bookings; staff list everyone’s', async () => {
    const { resource, slots } = await resourceWithSlots();
    const [a, b] = [await newCustomer(t.app), await newCustomer(t.app)];

    await book(a, resource.id, slots[0]!.startsAt).expect(201);
    await book(b, resource.id, slots[1]!.startsAt).expect(201);

    const mine = await request(t.app).get('/bookings').set('authorization', a).json<Booking[]>();
    const all = await request(t.app)
      .get('/bookings')
      .query({ resourceId: resource.id })
      .set('authorization', staff)
      .json<Booking[]>();

    expect(mine.map((x) => x.startsAt)).toEqual([slots[0]!.startsAt]);
    expect(all.map((x) => x.startsAt)).toEqual([slots[0]!.startsAt, slots[1]!.startsAt]);
  });
});

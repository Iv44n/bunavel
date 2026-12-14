import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { getTransactionHostToken } from 'bunavel/drizzle';
import { request } from 'bunavel/testing';
import { and, eq, sql } from 'drizzle-orm';
import { bookings, resources, users } from '../src/database/schema';
import {
  PG_URL,
  STAFF,
  book,
  dateIn,
  deleteCommitted,
  login,
  newCustomer,
  newResource,
  resourceWithSlots,
  startApp,
  type SlotBody,
  type TestApp,
} from './support/app';

/*
 * Races between requests. These can't run inside one rolled-back transaction: every request
 * would share it, its connection and its locks, so nothing would wait for anything. They
 * commit for real on the test database, and afterEach() deletes what they wrote.
 */
describe.skipIf(!PG_URL)('booking races (TEST_PG_URL, committed)', () => {
  let t: TestApp;
  let staff: string;

  beforeAll(async () => {
    t = await startApp();
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  afterEach(() => deleteCommitted(t.db));

  afterAll(() => t?.close());

  test('concurrent requests for one slot make exactly one booking', async () => {
    const { resource, slots } = await resourceWithSlots(t.app, staff);
    const customers = await Promise.all(Array.from({ length: 8 }, () => newCustomer(t.app)));

    // Open the pool's connections first, so the eight requests really run side by side.
    await Promise.all(customers.map(() => t.db.execute(sql`select pg_sleep(0.05)`)));
    const statuses = await Promise.all(
      customers.map((c) => book(t.app, c, resource.id, slots[1]!.startsAt).then((r) => r.status)),
    );

    expect(statuses.sort()).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);

    const confirmed = await t.db.$count(
      bookings,
      and(eq(bookings.resourceId, resource.id), eq(bookings.status, 'confirmed')),
    );

    expect(confirmed).toBe(1);
  });

  test('a booking waits for another booking of the same resource to commit', async () => {
    const { resource, slots } = await resourceWithSlots(t.app, staff);
    const customer = await newCustomer(t.app);
    const [owner] = await t.db.select().from(users).where(eq(users.email, STAFF.email));
    const host = t.app.get(getTransactionHostToken());
    let resolved = false;
    let pending: Promise<number> | undefined;

    // Play a booking in flight: hold the resource lock, book the slot, then commit.
    await t.db.transaction(async (tx) => {
      await tx.select().from(resources).where(eq(resources.id, resource.id)).for('update');
      // Sent from outside this transaction: the request has to run on a connection of its own.
      pending = host.withoutTransaction(() =>
        book(t.app, customer, resource.id, slots[0]!.startsAt).then((res) => {
          resolved = true;

          return res.status;
        }),
      );
      await Bun.sleep(200);
      expect(resolved).toBe(false); // the request is waiting for the lock
      await tx.insert(bookings).values({
        resourceId: resource.id,
        userId: owner!.id,
        startsAt: new Date(slots[0]!.startsAt),
        endsAt: new Date(slots[1]!.startsAt),
      });
    });

    // Once the lock is released, the request sees the booking and refuses the slot.
    expect(await pending).toBe(409);
  });

  test('a customer holds at most five upcoming bookings, even booking at once', async () => {
    const resource = await newResource(t.app, staff, { closesAt: '15:00' }); // six slots
    const date = dateIn(6, 'Europe/Berlin');
    const { slots } = await request(t.app)
      .get(`/resources/${resource.id}/slots`)
      .query({ date })
      .json<{ slots: SlotBody[] }>();
    const customer = await newCustomer(t.app);
    const statuses = await Promise.all(
      slots.map((s) => book(t.app, customer, resource.id, s.startsAt).then((r) => r.status)),
    );

    expect(slots).toHaveLength(6);
    expect(statuses.sort()).toEqual([201, 201, 201, 201, 201, 422]);
  });
});

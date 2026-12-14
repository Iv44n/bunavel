import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import { eq } from 'drizzle-orm';
import { bookings, users } from '../src/database/schema';
import { ResourcesRepository } from '../src/resources/resources.repository';
import {
  PG_URL,
  STAFF,
  book as bookAs,
  dateIn,
  inRollback,
  login,
  newResource,
  newCustomer,
  resourceWithSlots as newResourceWithSlots,
  startApp,
  type SlotBody as Slot,
  type TestApp,
} from './support/app';

/*
 * Each test runs in inRollback(): a transaction that rolls back at the end, so the tests don't
 * see each other's bookings. The races are in bookings-concurrency.e2e.test.ts, which commits.
 */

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
    t = await startApp();
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  afterAll(() => t?.close());

  const resourceWithSlots = (timeZone?: string) => newResourceWithSlots(t.app, staff, timeZone);
  const book = (auth: string, resourceId: number, startsAt: string) =>
    bookAs(t.app, auth, resourceId, startsAt);

  test('books a free slot, which then leaves the free list', () =>
    inRollback(t.app, async () => {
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
    }));

  test('the same instant written with another offset is the same slot', () =>
    inRollback(t.app, async () => {
      const { resource, slots } = await resourceWithSlots();
      const [first, second] = [await newCustomer(t.app), await newCustomer(t.app)];

      await book(first, resource.id, slots[0]!.localStartsAt).expect(201); // +01:00 or +02:00
      await book(second, resource.id, slots[0]!.startsAt).expect(409); // the same instant in UTC
    }));

  test('refuses times that are not the start of a slot', () =>
    inRollback(t.app, async () => {
      const customer = await newCustomer(t.app);
      const { resource, date } = await resourceWithSlots('UTC');

      await book(customer, resource.id, `${date}T09:30:00Z`).expect(422); // mid-slot
      await book(customer, resource.id, `${date}T12:00:00Z`).expect(422); // closing time
      await book(customer, resource.id, `${date}T08:00:00Z`).expect(422); // before opening
      await book(customer, resource.id, `${dateIn(-1, 'UTC')}T09:00:00Z`).expect(422); // the past
      await book(customer, resource.id, `${dateIn(500, 'UTC')}T09:00:00Z`).expect(422); // too far
      await book(customer, resource.id, `${date}T09:00:00`).expect(400); // no offset: ambiguous
    }));

  test('the database refuses overlapping bookings even past the service', () =>
    inRollback(t.app, async () => {
      const { resource, slots } = await resourceWithSlots();
      const customer = await newCustomer(t.app);

      await book(customer, resource.id, slots[0]!.startsAt).expect(201);

      const [owner] = await t.db.select().from(users).where(eq(users.email, STAFF.email));
      const start = new Date(slots[0]!.startsAt).getTime();
      // Half an hour into the booked slot, inserted straight into the table.
      const overlapping = {
        resourceId: resource.id,
        userId: owner!.id,
        startsAt: new Date(start + 30 * 60_000),
        endsAt: new Date(start + 90 * 60_000),
      };

      // Inside the test's transaction, db.transaction() is a savepoint: the failed insert rolls
      // back to it instead of aborting the whole transaction.
      const error = await t.db
        .transaction((tx) => tx.insert(bookings).values(overlapping))
        .catch((e: unknown) => e);

      expect((error as Error).cause).toMatchObject({ constraint: 'bookings_no_overlap' });
    }));

  test('staff are not limited', () =>
    inRollback(t.app, async () => {
      const resource = await newResource(t.app, staff, { closesAt: '15:00' });
      const { slots } = await request(t.app)
        .get(`/resources/${resource.id}/slots`)
        .query({ date: dateIn(7, 'Europe/Berlin') })
        .json<{ slots: Slot[] }>();

      for (const s of slots) await book(staff, resource.id, s.startsAt).expect(201);
    }));

  test('cancelling frees the slot; only the owner or staff may cancel', () =>
    inRollback(t.app, async () => {
      const { resource, slots } = await resourceWithSlots();
      const [owner, other] = [await newCustomer(t.app), await newCustomer(t.app)];
      const booking = await book(owner, resource.id, slots[2]!.startsAt)
        .expect(201)
        .json<Booking>();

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
      const rebooked = await book(other, resource.id, slots[2]!.startsAt)
        .expect(201)
        .json<Booking>();

      await request(t.app)
        .post(`/bookings/${rebooked.id}/cancel`)
        .set('authorization', staff)
        .expect(200);
    }));

  test('customers list their own bookings; staff list everyone’s', () =>
    inRollback(t.app, async () => {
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
    }));
});

/** A repository whose slot check has a bug: it reports every slot free. */
class EverySlotFree extends ResourcesRepository {
  override async slots(...args: Parameters<ResourcesRepository['slots']>) {
    return (await super.slots(...args)).map((slot) => ({ ...slot, free: true }));
  }
}

describe.skipIf(!PG_URL)('the exclusion constraint behind the service (TEST_PG_URL)', () => {
  let t: TestApp;
  let staff: string;

  beforeAll(async () => {
    t = await startApp({}, (builder) =>
      builder.overrideProvider(ResourcesRepository).useClass(EverySlotFree),
    );
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  afterAll(() => t?.close());

  test('a booking that gets past the service is refused by Postgres with a 409', () =>
    inRollback(t.app, async () => {
      const { resource, slots } = await newResourceWithSlots(t.app, staff);
      const [first, second] = [await newCustomer(t.app), await newCustomer(t.app)];

      await bookAs(t.app, first, resource.id, slots[0]!.startsAt).expect(201);

      // The service now thinks the slot is free and inserts; bookings_no_overlap refuses it, and
      // bunavel's SQL error mapping answers 409 instead of 500.
      await bookAs(t.app, second, resource.id, slots[0]!.startsAt).expect(409, {
        statusCode: 409,
        message: 'Conflicts with an existing record',
      });
    }));
});

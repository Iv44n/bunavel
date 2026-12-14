import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request } from 'bunavel/testing';
import {
  PG_URL,
  inRollback,
  STAFF,
  dateIn,
  login,
  newCustomer,
  newResource,
  nextFallBack,
  nextSpringForward,
  startApp,
  type TestApp,
} from './support/app';

type Slots = {
  date: string;
  timeZone: string;
  slots: { startsAt: string; endsAt: string; localStartsAt: string }[];
};

describe.skipIf(!PG_URL)('resources and slots (TEST_PG_URL)', () => {
  let t: TestApp;
  let staff: string;

  beforeAll(async () => {
    t = await startApp();
    staff = await login(t.app, STAFF.email, STAFF.password);
  });

  afterAll(() => t?.close());

  const slotsOf = (id: number, date: string) =>
    request(t.app).get(`/resources/${id}/slots`).query({ date }).expect(200).json<Slots>();

  test('staff create resources; customers cannot', () =>
    inRollback(t.app, async () => {
      const court = await newResource(t.app, staff, { name: 'Court A' });

      expect(court).toMatchObject({ name: 'Court A', opensAt: '09:00', active: true });
      await request(t.app).get(`/resources/${court.id}`).expect(200, court);

      const customer = await newCustomer(t.app);

      await request(t.app)
        .post('/resources')
        .set('authorization', customer)
        .send({ ...court, id: undefined })
        .expect(403);
    }));

  test('refuses unknown time zones, fixed offsets and hours in the wrong order', () =>
    inRollback(t.app, async () => {
      const base = { name: 'X', opensAt: '09:00', closesAt: '17:00', slotMinutes: 30 };
      const create = (body: object) =>
        request(t.app).post('/resources').set('authorization', staff).send(body);

      await create({ ...base, timeZone: 'Mars/Olympus_Mons' }).expect(400);
      await create({ ...base, timeZone: '+02:00' }).expect(400);
      await create({ ...base, timeZone: 'UTC', closesAt: '08:00' }).expect(400);

      const r = await newResource(t.app, staff);

      await request(t.app)
        .patch(`/resources/${r.id}`)
        .set('authorization', staff)
        .send({ closesAt: '08:00' })
        .expect(422);
    }));

  test('slots follow the resource time zone across a daylight saving change', () =>
    inRollback(t.app, async () => {
      const court = await newResource(t.app, staff); // 09:00-12:00 in Europe/Berlin
      const springForward = nextSpringForward();
      const dayBefore = new Date(Date.parse(springForward) - 86_400_000).toISOString().slice(0, 10);
      const before = await slotsOf(court.id, dayBefore);
      const after = await slotsOf(court.id, springForward);

      // 09:00 local is 08:00Z in winter time (+01:00) and 07:00Z in summer time (+02:00).
      expect(before.slots.map((s) => s.startsAt)).toEqual([
        `${dayBefore}T08:00:00.000Z`,
        `${dayBefore}T09:00:00.000Z`,
        `${dayBefore}T10:00:00.000Z`,
      ]);
      expect(after.slots.map((s) => s.startsAt)).toEqual([
        `${springForward}T07:00:00.000Z`,
        `${springForward}T08:00:00.000Z`,
        `${springForward}T09:00:00.000Z`,
      ]);
      expect(after.slots[0]!.localStartsAt).toBe(`${springForward}T09:00:00+02:00`);
      expect(before.slots[0]!.localStartsAt).toBe(`${dayBefore}T09:00:00+01:00`);
    }));

  test('the hour that repeats when the clocks go back is two slots', () =>
    inRollback(t.app, async () => {
      const night = await newResource(t.app, staff, { opensAt: '01:00', closesAt: '04:00' });
      const fallBack = nextFallBack();
      const { slots } = await slotsOf(night.id, fallBack);

      // 01:00 to 04:00 local is four real hours that day: 02:00 happens twice.
      expect(slots.map((s) => s.localStartsAt.slice(11))).toEqual([
        '01:00:00+02:00',
        '02:00:00+02:00',
        '02:00:00+01:00',
        '03:00:00+01:00',
      ]);
    }));

  test('an opening time inside the skipped hour is read as after the jump', () =>
    inRollback(t.app, async () => {
      // 02:30 doesn't exist on the spring-forward day: Postgres reads it as 03:30 summer time.
      const early = await newResource(t.app, staff, { opensAt: '02:30', closesAt: '05:30' });
      const day = nextSpringForward();
      const { slots } = await slotsOf(early.id, day);

      expect(slots.map((s) => s.localStartsAt.slice(11))).toEqual([
        '03:30:00+02:00',
        '04:30:00+02:00',
      ]);
    }));

  test('no slots past the booking horizon', () =>
    inRollback(t.app, async () => {
      const court = await newResource(t.app, staff);

      expect((await slotsOf(court.id, dateIn(401, 'Europe/Berlin'))).slots).toEqual([]);
    }));

  test('the date is a day in the resource time zone, not in UTC', () =>
    inRollback(t.app, async () => {
      // 09:00 in Auckland is still the previous day in UTC.
      const auckland = await newResource(t.app, staff, { timeZone: 'Pacific/Auckland' });
      const date = dateIn(10, 'Pacific/Auckland');
      const { slots } = await slotsOf(auckland.id, date);

      expect(slots).toHaveLength(3);
      expect(slots.every((s) => s.localStartsAt.startsWith(`${date}T`))).toBe(true);
      expect(slots[0]!.startsAt.slice(0, 10)).not.toBe(date);
    }));

  test('inactive resources are hidden and have no slots', () =>
    inRollback(t.app, async () => {
      const old = await newResource(t.app, staff);

      await request(t.app)
        .patch(`/resources/${old.id}`)
        .set('authorization', staff)
        .send({ active: false })
        .expect(200);
      await request(t.app).get(`/resources/${old.id}`).expect(404);
      await request(t.app)
        .get(`/resources/${old.id}/slots`)
        .query({ date: dateIn(1, 'Europe/Berlin') })
        .expect(404);
    }));
});

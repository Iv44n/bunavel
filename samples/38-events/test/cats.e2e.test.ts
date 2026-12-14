import { afterAll, beforeAll, expect, test } from 'bun:test';
import { EventEmitter } from 'bunavel/events';
import { Test, request, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

type Cat = { id: number; name: string; owner?: string };
type Audit = {
  entries: Array<{ seq: number; event: string; catId?: number }>;
  counts: Record<string, number>;
};

let app: TestingModule;

beforeAll(async () => {
  app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await app.init();
});

afterAll(async () => {
  await app?.close();
});

test('creating, adopting and a vet visit reach the right listeners', async () => {
  const tom = await request(app).post('/cats').send({ name: 'Tom' }).expect(201).json<Cat>();

  // emitAsync('cat.adopted') waited for the async congratulation before answering.
  await request(app)
    .post(`/cats/${tom.id}/adopt`)
    .send({ owner: 'Ann' })
    .expect(200, { id: tom.id, name: 'Tom', owner: 'Ann' });
  await request(app)
    .post(`/cats/${tom.id}/vet-visits`)
    .send({ kind: 'vaccination', vet: 'Dr. Lee' })
    .expect(200);

  await request(app)
    .get('/notifications')
    .expect(200, [
      'Tom is looking for a home',
      'Congratulations Ann, Tom is yours',
      'Tom had a vaccination with Dr. Lee',
    ]);

  // The `async: true` counter runs after the emit; wait for it.
  await app.get(EventEmitter).idle();

  const audit = await request(app).get('/audit').expect(200).json<Audit>();

  // cat.** saw all three events, cat.* only the two with one segment after "cat".
  expect(audit.entries.map((e) => e.event)).toEqual([
    'cat.created',
    'cat.adopted',
    'cat.vet.vaccination',
  ]);
  expect(audit.entries.every((e) => e.catId === tom.id)).toBe(true);
  expect(audit.counts).toEqual({ 'cat.created': 1, 'cat.adopted': 1 });
});

test('a cat is adopted once; the second attempt emits nothing', async () => {
  const kit = await request(app).post('/cats').send({ name: 'Kit' }).expect(201).json<Cat>();
  const emitter = app.get(EventEmitter);
  const seen: string[] = [];
  const off = emitter.on('cat.adopted', (adoption) => seen.push(adoption.owner));

  await request(app).post(`/cats/${kit.id}/adopt`).send({ owner: 'Bo' }).expect(200);
  await request(app).post(`/cats/${kit.id}/adopt`).send({ owner: 'Cy' }).expect(409);
  off();
  expect(seen).toEqual(['Bo']);
});

test('invalid input is rejected before any event', async () => {
  const before = (await request(app).get('/audit').json<Audit>()).entries.length;

  await request(app).post('/cats').send({ name: '' }).expect(400);
  await request(app).post('/cats/1/vet-visits').send({ kind: 'grooming', vet: 'x' }).expect(400);

  const after = (await request(app).get('/audit').json<Audit>()).entries.length;

  expect(after).toBe(before);
});

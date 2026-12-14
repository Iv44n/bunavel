import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Application } from 'bunavel';
import { request } from 'bunavel/testing';
import type { TokenPair } from '../src/identity/dto/tokens.dto';
import { PG_URL, bearer, bootApp, signUp } from './support/app';

interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

describe.skipIf(!PG_URL)('notes (e2e, TEST_PG_URL)', () => {
  let app: Application;
  let close: () => Promise<void>;
  let ada: TokenPair;
  let grace: TokenPair;

  beforeAll(async () => {
    ({ app, close } = await bootApp());
    ada = await signUp(app, 'ada@example.com', 'Ada');
    grace = await signUp(app, 'grace@example.com', 'Grace');
  });

  afterAll(() => close());

  const create = (tokens: TokenPair, title: string, body = '') =>
    request(app).post('/notes').set(bearer(tokens)).send({ title, body }).expect(201).json<Note>();

  test('creates, reads, updates and deletes a note', async () => {
    const res = await request(app)
      .post('/notes')
      .set(bearer(ada))
      .send({ title: 'Groceries', body: 'Milk, eggs' })
      .expect(201);
    const note = res.body as Note;

    expect(res.headers.get('location')).toBe(`/notes/${note.id}`);
    expect(note).toMatchObject({ title: 'Groceries', body: 'Milk, eggs' });
    expect(await request(app).get(`/notes/${note.id}`).set(bearer(ada)).expect(200).json()).toEqual(
      note,
    );

    const updated = await request(app)
      .patch(`/notes/${note.id}`)
      .set(bearer(ada))
      .send({ body: 'Milk, eggs, bread' })
      .expect(200)
      .json<Note>();

    expect(updated).toMatchObject({ title: 'Groceries', body: 'Milk, eggs, bread' });
    expect(Date.parse(updated.updatedAt)).toBeGreaterThanOrEqual(Date.parse(note.updatedAt));

    await request(app).delete(`/notes/${note.id}`).set(bearer(ada)).expect(204);
    await request(app).get(`/notes/${note.id}`).set(bearer(ada)).expect(404);
    await request(app).delete(`/notes/${note.id}`).set(bearer(ada)).expect(404);
  });

  test("a user can't see or change another user's notes", async () => {
    const secret = await create(ada, 'Diary');

    await request(app).get(`/notes/${secret.id}`).set(bearer(grace)).expect(404);
    await request(app)
      .patch(`/notes/${secret.id}`)
      .set(bearer(grace))
      .send({ title: 'Mine' })
      .expect(404);
    await request(app).delete(`/notes/${secret.id}`).set(bearer(grace)).expect(404);

    const page = await request(app).get('/notes').set(bearer(grace)).json<{ items: Note[] }>();

    expect(page.items.map((n) => n.id)).not.toContain(secret.id);
  });

  test('lists newest first, with pagination and search', async () => {
    const linus = await signUp(app, 'linus@example.com', 'Linus');

    for (const title of ['Kernel', 'Git', 'Email etiquette'])
      await create(linus, title, `About ${title}`);

    const page = await request(app)
      .get('/notes')
      .query({ limit: '2' })
      .set(bearer(linus))
      .expect(200)
      .json<{ items: Note[]; total: number }>();

    expect(page.total).toBe(3);
    expect(page.items.map((n) => n.title)).toEqual(['Email etiquette', 'Git']);

    const next = await request(app)
      .get('/notes')
      .query({ limit: '2', offset: '2' })
      .set(bearer(linus))
      .json<{ items: Note[] }>();

    expect(next.items.map((n) => n.title)).toEqual(['Kernel']);

    const found = await request(app)
      .get('/notes')
      .query({ q: 'git' })
      .set(bearer(linus))
      .json<{ items: Note[]; total: number }>();

    expect(found).toMatchObject({ total: 1, items: [{ title: 'Git' }] });

    // `%` and `_` match themselves, and an empty `q` lists everything.
    await create(linus, '100% done');

    const percent = await request(app)
      .get('/notes')
      .query({ q: '%' })
      .set(bearer(linus))
      .json<{ items: Note[] }>();
    const everything = await request(app)
      .get('/notes')
      .query({ q: '' })
      .set(bearer(linus))
      .expect(200)
      .json<{ total: number }>();

    expect(percent.items.map((n) => n.title)).toEqual(['100% done']);
    expect(everything.total).toBe(4);
    await request(app)
      .get('/notes')
      .query({ q: 'x'.repeat(101) })
      .set(bearer(linus))
      .expect(400);
  });

  test('validates bodies, ids and queries', async () => {
    await request(app).post('/notes').set(bearer(ada)).send({ title: '' }).expect(400);
    await request(app).get('/notes/not-a-uuid').set(bearer(ada)).expect(400);
    await request(app).get('/notes').query({ limit: '500' }).set(bearer(ada)).expect(400);

    const note = await create(ada, 'Empty patch');

    await request(app).patch(`/notes/${note.id}`).set(bearer(ada)).send({}).expect(400);
  });

  test('every notes route needs an access token', async () => {
    await request(app).get('/notes').expect(401);
    await request(app).post('/notes').send({ title: 'x' }).expect(401);
  });
});

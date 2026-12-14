import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request, type TestingModule } from 'bunavel/testing';
import type { Note } from '../src/notes/interfaces/note.interface';
import { ADA, GRACE, compileApp, useTestEnv } from './helpers';

describe('notes (e2e)', () => {
  let app: TestingModule;
  let restoreEnv: () => void;

  beforeAll(async () => {
    restoreEnv = useTestEnv();
    app = await compileApp();
  });

  afterAll(async () => {
    await app.close();
    restoreEnv();
  });

  test('requires a valid bearer token', async () => {
    await request(app).get('/notes').expect(401);
    await request(app).get('/notes').set('authorization', 'Bearer nope').expect(401);
    // The development tokens are not accepted once API_TOKENS is set.
    await request(app).get('/notes').set('authorization', 'Bearer dev-token-ada').expect(401);
  });

  test('creates, searches, reads and deletes a note', async () => {
    const note = await request(app)
      .post('/notes')
      .set(ADA)
      .send({ title: 'Dentist', body: 'Appointment on Friday at 9am with Dr. Lee.' })
      .expect(201)
      .json<Note>();

    expect(note).toMatchObject({ ownerId: 'ada', title: 'Dentist' });
    expect(await request(app).get('/notes?q=friday appointment').set(ADA).json()).toEqual([note]);
    expect(await request(app).get('/notes?q=holiday').set(ADA).json()).toEqual([]);
    await request(app).get(`/notes/${note.id}`).set(ADA).expect(200, note);
    await request(app).delete(`/notes/${note.id}`).set(ADA).expect(204);
    await request(app).get(`/notes/${note.id}`).set(ADA).expect(404);
  });

  test("one user can't see or delete another's notes", async () => {
    const note = await request(app)
      .post('/notes')
      .set(ADA)
      .send({ title: 'Private', body: 'Only for Ada.' })
      .json<Note>();

    expect(await request(app).get('/notes').set(GRACE).json()).toEqual([]);
    await request(app).get(`/notes/${note.id}`).set(GRACE).expect(404);
    await request(app).delete(`/notes/${note.id}`).set(GRACE).expect(404);
    await request(app).get(`/notes/${note.id}`).set(ADA).expect(200);
  });

  test('validates the body', async () => {
    await request(app).post('/notes').set(ADA).send({ title: '' }).expect(400);
  });
});

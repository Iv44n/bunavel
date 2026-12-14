import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { request, type TestingModule } from 'bunavel/testing';
import type { Conversation } from '../src/chat/interfaces/conversation.interface';
import type { Note } from '../src/notes/interfaces/note.interface';
import { ADA, GRACE, answerOf, compileApp, parseSse, useTestEnv } from './helpers';

describe('chat (e2e)', () => {
  let app: TestingModule;
  let restoreEnv: () => void;

  beforeAll(async () => {
    restoreEnv = useTestEnv();
    app = await compileApp();
    await request(app)
      .post('/notes')
      .set(ADA)
      .send({ title: 'Wifi', body: 'The office wifi password is correct-horse-42.' })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
    restoreEnv();
  });

  const ask = (auth: Record<string, string>, body: object) =>
    request(app).post('/chat').set(auth).send(body);

  test('streams tool calls, their results and the answer as SSE', async () => {
    const res = await ask(ADA, { message: 'What is the wifi password?' })
      .expect(200)
      .expect('content-type', 'text/event-stream');
    const events = parseSse(res.text);

    expect(events.map((e) => e.event)).toEqual([
      'conversation',
      ...Array(5).fill('delta'), // "Let me check your notes. "
      'tool_call',
      'tool_result',
      'tool_call',
      'tool_result',
      ...Array(11).fill('delta'),
      'done',
    ]);
    expect(events[6]?.data).toMatchObject({ name: 'search_notes' });
    expect(events[8]?.data).toMatchObject({ name: 'read_note' });

    expect(answerOf(events)).toBe(
      'Let me check your notes. According to your note "Wifi": The office wifi password is correct-horse-42.',
    );
  });

  test('keeps the conversation, and only its owner can read or continue it', async () => {
    const first = parseSse((await ask(ADA, { message: 'wifi?' })).text);
    const { id } = first[0]!.data as { id: string };

    await ask(ADA, {
      message: 'Remember that the bins go out on Tuesday',
      conversationId: id,
    }).expect(200);

    const conversation = await request(app)
      .get(`/chat/conversations/${id}`)
      .set(ADA)
      .json<Conversation>();

    expect(conversation.messages.filter((m) => m.role === 'user')).toHaveLength(2);
    await request(app).get(`/chat/conversations/${id}`).set(GRACE).expect(404);
    await ask(GRACE, { message: 'hi', conversationId: id }).expect(404);

    // The create_note tool saved the note for Ada, through the same service as the routes.
    const notes = await request(app).get('/notes?q=bins tuesday').set(ADA).json<Note[]>();

    expect(notes[0]?.body).toBe('the bins go out on Tuesday');
  });

  test("a user's question never reaches another user's notes", async () => {
    const events = parseSse((await ask(GRACE, { message: 'What is the wifi password?' })).text);

    expect(JSON.stringify(events)).not.toContain('correct-horse-42');
    expect(answerOf(events)).toContain("couldn't find anything");
  });

  test('a bad request is a JSON error before any stream starts', async () => {
    await ask(ADA, { message: '' }).expect(400).expect('content-type', /json/);
    await ask(ADA, { message: 'hi', conversationId: crypto.randomUUID() }).expect(404);
    await request(app).post('/chat').send({ message: 'hi' }).expect(401);
  });

  test('a second turn while a reply is streaming gets a 409', async () => {
    const first = parseSse((await ask(ADA, { message: 'wifi?' })).text);
    const { id } = first[0]!.data as { id: string };
    // app.handle() returns as soon as the stream starts; unread, the reply stays in progress.
    const streaming = await app.handle(
      new Request('http://localhost/chat', {
        method: 'POST',
        headers: { ...ADA, 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'wifi again?', conversationId: id }),
      }),
    );

    await ask(ADA, { message: 'and now?', conversationId: id }).expect(409);
    await streaming.text(); // let the first reply finish
    await ask(ADA, { message: 'and now?', conversationId: id }).expect(200);
  });
});

describe('chat rate limit (e2e)', () => {
  test('replies are limited per user', async () => {
    const restoreEnv = useTestEnv();
    const app = await compileApp();
    const ask = (auth: Record<string, string>) =>
      request(app).post('/chat').set(auth).send({ message: 'hi' });
    const statuses: number[] = [];

    for (let i = 0; i < 21; i++) statuses.push((await ask(ADA)).status);

    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    await ask(GRACE).expect(200); // another user has a count of their own
    await app.close();
    restoreEnv();
  });
});

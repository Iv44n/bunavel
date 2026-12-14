import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TestingModule } from 'bunavel/testing';
import { NotesService } from '../src/notes/notes.service';
import { FakeModel, call, compileWithFake, reply } from './fake-model';

describe('ChatService with a fake model', () => {
  let app: TestingModule;
  const model = new FakeModel();

  beforeAll(async () => {
    // Any ChatModel can be bound: this is where a real provider plugs in, too.
    app = await compileWithFake(model);
  });

  afterAll(() => app.close());

  test("tool arguments can't reach another user's note", async () => {
    const adasNote = app.get(NotesService).create('ada', { title: 'Secret', body: 'ada only' });

    // The model (perhaps prompt-injected) asks for Ada's note id while Grace is chatting.
    model.turns = [[call('read_note', { id: adasNote.id })]];

    const { events } = await reply(app, 'grace', 'read that note');
    const result = events.find((e) => e.event === 'tool_result');

    expect(result?.data).toMatchObject({
      isError: true,
      content: `No note with id ${adasNote.id}`,
    });
    expect(JSON.stringify(events)).not.toContain('ada only');
  });

  test('invalid tool input goes back to the model as an error result', async () => {
    model.turns = [[call('read_note', { id: 'not-a-uuid' })], [{ type: 'text', delta: 'sorry' }]];

    const { events } = await reply(app, 'ada', 'x');
    const toolMessage = model.requests.at(-1)?.messages.at(-1);

    expect(events.find((e) => e.event === 'tool_result')?.data).toMatchObject({ isError: true });
    expect(toolMessage).toMatchObject({ role: 'tool', isError: true });
    expect(events.at(-1)).toMatchObject({ event: 'done', data: { steps: 2 } });
  });

  test('stops a model that keeps calling tools', async () => {
    model.turns = Array.from({ length: 10 }, () => [call('search_notes', { query: 'loop' })]);

    const { events } = await reply(app, 'ada', 'loop');

    expect(events.filter((e) => e.event === 'tool_call')).toHaveLength(5);
    expect(events.at(-1)).toEqual({
      event: 'error',
      data: { message: 'Stopped after 5 model calls' },
    });
    model.turns = [];
  });
});

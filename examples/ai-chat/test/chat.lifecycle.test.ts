import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { ConflictException } from 'bunavel';
import type { TestingModule } from 'bunavel/testing';
import { MAX_CONVERSATIONS, MAX_MESSAGES } from '../src/chat/chat.constants';
import { ChatService } from '../src/chat/chat.service';
import { ConversationsStore } from '../src/chat/conversations.store';
import type { ChatEvent } from '../src/chat/interfaces/chat-event.interface';
import { FakeModel, call, compileWithFake, reply } from './fake-model';

describe('a reply that ends early, fails or overlaps', () => {
  let app: TestingModule;
  const model = new FakeModel();

  beforeAll(async () => {
    app = await compileWithFake(model);
  });

  afterAll(() => app.close());

  test('a client that leaves mid-tool-round leaves no tool call unanswered', async () => {
    model.turns = [[call('search_notes', { query: 'a' }), call('search_notes', { query: 'b' })]];

    const conversation = app.get(ConversationsStore).start('ada');
    const events: ChatEvent[] = [];

    for await (const event of app
      .get(ChatService)
      .reply('ada', conversation, 'hi', AbortSignal.any([]))) {
      events.push(event);

      if (event.event === 'tool_result') break; // the client disconnects after the first result
    }

    expect(conversation.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool']);
    expect(conversation.messages.at(-1)).toMatchObject({ content: 'Cancelled', isError: true });
    // The lock is released, so the conversation takes the next turn.
    expect(() =>
      app.get(ChatService).reply('ada', conversation, 'again', AbortSignal.any([])),
    ).not.toThrow();
  });

  test('a reply cut off by its signal stops calling the model and says so', async () => {
    const abort = new AbortController();

    model.requests = [];
    model.turns = [
      async function* (request) {
        yield { type: 'text', delta: 'Thinking ' };
        abort.abort(new DOMException('timed out', 'TimeoutError'));

        if (request.signal.aborted) throw request.signal.reason;
      },
    ];

    const { events, conversation } = await reply(app, 'ada', 'slow', abort.signal);

    expect(model.requests).toHaveLength(1);
    expect(events.at(-1)).toEqual({
      event: 'error',
      data: { message: 'The reply took too long and was stopped' },
    });
    expect(conversation.messages.map((m) => m.role)).toEqual(['user']);
  });

  test('a failing model ends the reply with an error event', async () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {});

    model.turns = [
      // eslint-disable-next-line require-yield
      async function* () {
        throw new Error('provider is down');
      },
    ];

    const { events } = await reply(app, 'ada', 'hi');

    quiet.mockRestore();
    expect(events.at(-1)).toEqual({
      event: 'error',
      data: { message: 'The model failed; try again' },
    });
  });

  test('a conversation takes one turn at a time', async () => {
    const conversation = app.get(ConversationsStore).start('ada');
    const chat = app.get(ChatService);
    const first = chat.reply('ada', conversation, 'one', AbortSignal.any([]));

    expect(() => chat.reply('ada', conversation, 'two', AbortSignal.any([]))).toThrow(
      ConflictException,
    );
    await first.return?.();
    expect(() => chat.reply('ada', conversation, 'two', AbortSignal.any([]))).not.toThrow();
  });

  test('conversations and their length are capped', () => {
    const store = app.get(ConversationsStore);
    const first = store.start('cap');

    for (let i = 0; i < MAX_CONVERSATIONS; i++) store.start('cap');

    expect(store.list('cap')).toHaveLength(MAX_CONVERSATIONS);
    expect(store.find('cap', first.id)).toBeUndefined(); // the oldest was dropped

    const full = store.start('cap');

    full.messages = Array.from({ length: MAX_MESSAGES }, () => ({ role: 'user', content: 'x' }));
    expect(() => app.get(ChatService).reply('cap', full, 'more', AbortSignal.any([]))).toThrow(
      'This conversation is full',
    );
  });
});

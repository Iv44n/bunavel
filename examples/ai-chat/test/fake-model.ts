import { Test, type TestingModule } from 'bunavel/testing';
import { ChatModule } from '../src/chat/chat.module';
import { ChatService } from '../src/chat/chat.service';
import { ConversationsStore } from '../src/chat/conversations.store';
import type { ChatEvent } from '../src/chat/interfaces/chat-event.interface';
import type { ModelEvent, ModelRequest } from '../src/chat/interfaces/chat-message.interface';
import type { Conversation } from '../src/chat/interfaces/conversation.interface';
import { ChatModel } from '../src/chat/model/chat-model';

type Turn = ModelEvent[] | ((request: ModelRequest) => AsyncIterable<ModelEvent>);

/** A model that replays a fixed list of turns, one per call, and records what it was sent. */
export class FakeModel extends ChatModel {
  turns: Turn[] = [];
  requests: ModelRequest[] = [];

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push({ ...request, messages: [...request.messages] });

    const turn = this.turns.shift() ?? [{ type: 'text', delta: 'ok' }];

    yield* typeof turn === 'function' ? turn(request) : turn;
  }
}

export const call = (name: string, input: unknown): ModelEvent => ({
  type: 'tool_call',
  call: { id: crypto.randomUUID(), name, input },
});

/** ChatModule with the fake model bound: the same seam a real provider plugs into. */
export async function compileWithFake(model: FakeModel): Promise<TestingModule> {
  return Test.createTestingModule(ChatModule).overrideProvider(ChatModel).useValue(model).compile();
}

/** Runs a whole reply in a new conversation and collects its events. */
export async function reply(
  app: TestingModule,
  userId: string,
  message: string,
  signal = AbortSignal.any([]),
): Promise<{ events: ChatEvent[]; conversation: Conversation }> {
  const conversation = app.get(ConversationsStore).start(userId);
  const events: ChatEvent[] = [];

  for await (const event of app.get(ChatService).reply(userId, conversation, message, signal)) {
    events.push(event);
  }

  return { events, conversation };
}

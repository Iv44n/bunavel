import { expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { ChatModule } from '../src/chat/chat.module';
import { ChatService } from '../src/chat/chat.service';

test('a room keeps its last 50 messages', async () => {
  const moduleRef = await Test.createTestingModule(ChatModule).compile();
  const chat = moduleRef.get(ChatService);

  for (let i = 1; i <= 60; i++) chat.record('lobby', 'alice', `message ${i}`);

  const history = chat.history('lobby');

  expect(history).toHaveLength(50);
  expect(history[0]?.text).toBe('message 11');
  expect(chat.history('empty')).toEqual([]);
  await moduleRef.close();
});

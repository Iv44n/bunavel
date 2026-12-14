import { describe, expect, test } from 'bun:test';
import type { WsContext } from 'bunavel/ws';
import { HistoryDto } from '../src/chat/dto/room.dto';
import { InRoomGuard } from '../src/chat/guards/in-room.guard';

/** Just enough of a message context for the guard: the raw data and the client's rooms. */
function context(data: unknown, rooms: string[]): WsContext {
  return { data, client: { isIn: (room: string) => rooms.includes(room) } } as unknown as WsContext;
}

// No Redis needed: these always run.
describe('InRoomGuard (unit)', () => {
  const guard = new InRoomGuard();

  test('lets members of the named room through', () => {
    expect(guard.canActivate(context({ room: 'lobby' }, ['lobby']))).toBe(true);
    expect(guard.canActivate(context({ room: ' lobby ' }, ['lobby']))).toBe(true);
  });

  test('refuses other rooms, and data without a room', () => {
    expect(guard.canActivate(context({ room: 'kitchen' }, ['lobby']))).toBe(false);
    expect(guard.canActivate(context({}, ['lobby']))).toBe(false);
    expect(guard.canActivate(context('lobby', ['lobby']))).toBe(false);
    expect(guard.canActivate(context(null, ['lobby']))).toBe(false);
  });
});

describe('HistoryDto (unit)', () => {
  test('accepts a stream id as `before`, and nothing else', () => {
    expect(HistoryDto.parse({ room: 'a', before: '1765000000000-0' })).toEqual({
      room: 'a',
      before: '1765000000000-0',
      limit: 50,
    });
    expect(HistoryDto.safeParse({ room: 'a', before: '+' }).success).toBe(false);
    expect(HistoryDto.safeParse({ room: 'a', limit: 1000 }).success).toBe(false);
  });
});

import type { WsContext, WsGuard } from 'bunavel/ws';

/**
 * Lets a message through only when the sender has joined the room it names. Guards run before
 * validation, so `ctx.data` is still the raw data here.
 */
export class InRoomGuard implements WsGuard {
  canActivate(ctx: WsContext) {
    const data = ctx.data;
    const room =
      typeof data === 'object' && data !== null && 'room' in data ? data.room : undefined;

    return typeof room === 'string' && ctx.client.isIn(room.trim());
  }
}

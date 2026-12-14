import { WsException } from 'bunavel/ws';
import type { ChatUser } from '../interfaces/chat-user.interface';

/**
 * The connection's user, as `AuthGuard` set it on the upgrade (`ctx.user` and `client.user`).
 * Every connection has one, since the guard refuses the upgrade otherwise.
 */
export function chatUser(user: ChatUser | undefined): ChatUser {
  if (!user) throw new WsException('Not signed in');

  return user;
}

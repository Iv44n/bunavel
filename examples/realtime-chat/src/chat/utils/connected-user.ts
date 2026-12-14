import { WsException } from 'bunavel/ws';
import type { ChatUser } from '../../users/interfaces/chat-user.interface';

/**
 * The connection's user, as `ConnectionGuard` set it on the upgrade. Every connection has one,
 * since the guard refuses the upgrade otherwise; this narrows the type and fails loudly if not.
 */
export function connectedUser(user: ChatUser | undefined): ChatUser {
  if (!user) throw new WsException('Not signed in');

  return user;
}

import { SHUTDOWN_SIGNAL, UseGuards, inject } from 'bunavel';
import { Throttle, ThrottlerGuard, seconds } from 'bunavel/throttler';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsException,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type WsClient,
  type WsCtx,
} from 'bunavel/ws';
import { SessionsService } from '../users/sessions.service';
import { MAX_ROOMS_PER_CONNECTION, SESSION_HASH, SIGNED_OUT_CLOSE_CODE } from './chat.constants';
import { ConnectionsService } from './connections.service';
import { HistoryDto, RoomDto, SayDto, TypingDto } from './dto/room.dto';
import { ConnectionGuard } from './guards/connection.guard';
import { InRoomGuard } from './guards/in-room.guard';
import { LiveSessionGuard } from './guards/live-session.guard';
import { MessagesService } from './messages.service';
import { PresenceService } from './presence.service';
import { connectedUser } from './utils/connected-user';

/** Per user, per event: a client sending faster gets an exception reply instead. */
const tenSeconds = (limit: number) => Throttle({ default: { limit, ttl: seconds(10) } });

@WebSocketGateway('/chat', { heartbeat: { interval: 25_000, timeout: 10_000 } })
@UseGuards(ConnectionGuard) // class-level guards run on the upgrade: no ticket, no connection
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly messages = inject(MessagesService);
  private readonly presence = inject(PresenceService);
  private readonly connections = inject(ConnectionsService);
  private readonly sessions = inject(SessionsService);
  private readonly shutdown = inject(SHUTDOWN_SIGNAL);

  async handleConnection(client: WsClient) {
    const session = sessionOf(client);

    this.connections.add(session, client);

    // A sign-out between the handshake and this point would have found no socket to close.
    if (!(await this.sessions.isLive(session))) {
      client.close(SIGNED_OUT_CLOSE_CODE, 'Signed out');

      return;
    }

    client.send('welcome', { user: client.user });
  }

  async handleDisconnect(client: WsClient) {
    this.connections.remove(sessionOf(client), client);

    const offline = await this.presence.disconnect(client.id);

    // When the app is shutting down, Redis may already be closed: skip the announcements.
    if (this.shutdown.aborted) return;

    for (const room of offline) {
      client.namespace.to(room).emit('presence', { room, user: client.user, online: false });
    }
  }

  /** Joins a room: tells the others, and answers with who is online and the latest messages. */
  @SubscribeMessage('join', RoomDto)
  @UseGuards(LiveSessionGuard, ThrottlerGuard)
  @tenSeconds(30)
  async join(ctx: WsCtx<typeof RoomDto>) {
    const { room } = ctx.data;
    const user = connectedUser(ctx.user);

    if (
      !ctx.client.isIn(room) &&
      this.presence.roomCount(ctx.client.id) >= MAX_ROOMS_PER_CONNECTION
    ) {
      throw new WsException({ message: 'Too many rooms', code: 'TOO_MANY_ROOMS' });
    }

    ctx.client.join(room);

    if (await this.presence.join(ctx.client.id, user, room)) {
      ctx.client.broadcast(room, 'presence', { room, user, online: true });
    }

    return {
      room,
      online: await this.presence.online(room),
      messages: await this.messages.history(room, 50),
    };
  }

  @SubscribeMessage('leave', RoomDto)
  @UseGuards(LiveSessionGuard, ThrottlerGuard, InRoomGuard)
  @tenSeconds(10)
  async leave(ctx: WsCtx<typeof RoomDto>) {
    const { room } = ctx.data;

    ctx.client.leave(room);

    if (await this.presence.leave(ctx.client.id, room)) {
      ctx.client.broadcast(room, 'presence', { room, user: ctx.user, online: false });
    }

    return { room };
  }

  /** Stores the message, sends it to the rest of the room and answers the sender with it. */
  @SubscribeMessage('say', SayDto)
  @UseGuards(LiveSessionGuard, ThrottlerGuard, InRoomGuard)
  @tenSeconds(20)
  async say(ctx: WsCtx<typeof SayDto>) {
    const { room, text } = ctx.data;
    const message = await this.messages.record(room, connectedUser(ctx.user), text);

    ctx.client.broadcast(room, 'message', message);

    return message;
  }

  /** Typing indicators go to the others in the room and are never stored. */
  @SubscribeMessage('typing', TypingDto)
  @UseGuards(LiveSessionGuard, ThrottlerGuard, InRoomGuard)
  @tenSeconds(30)
  typing(ctx: WsCtx<typeof TypingDto>) {
    const { room, typing } = ctx.data;

    ctx.client.broadcast(room, 'typing', { room, user: ctx.user, typing });
  }

  /** Older messages, for scrolling back: pass the id of the oldest one you have as `before`. */
  @SubscribeMessage('history', HistoryDto)
  @UseGuards(LiveSessionGuard, ThrottlerGuard, InRoomGuard)
  @tenSeconds(20)
  history(ctx: WsCtx<typeof HistoryDto>) {
    return this.messages.history(ctx.data.room, ctx.data.limit, ctx.data.before);
  }
}

function sessionOf(client: WsClient): string {
  return client.state.get(SESSION_HASH) as string;
}

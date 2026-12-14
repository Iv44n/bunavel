import { UseGuards, inject } from 'bunavel';
import {
  SubscribeMessage,
  WebSocketGateway,
  WsException,
  type OnGatewayConnection,
  type WsClient,
  type WsCtx,
} from 'bunavel/ws';
import { AuthGuard } from '../auth/auth.guard';
import { chatUser } from '../auth/utils/chat-user';
import { ChatService } from './chat.service';
import { Roles } from './decorators/roles.decorator';
import { RoomSchema } from './dto/room.dto';
import { SendMessageSchema } from './dto/send-message.dto';
import { InRoomGuard } from './guards/in-room.guard';
import { RolesGuard } from './guards/roles.guard';

@WebSocketGateway('/chat', { heartbeat: { interval: 25_000, timeout: 10_000 } })
@UseGuards(AuthGuard) // class-level guards run on the upgrade: a bad token gets an HTTP 401
export class ChatGateway implements OnGatewayConnection {
  private readonly chat = inject(ChatService);

  handleConnection(client: WsClient) {
    client.send('welcome', { user: chatUser(client.user).name });
  }

  @SubscribeMessage('join', RoomSchema)
  join(ctx: WsCtx<typeof RoomSchema>) {
    const { room } = ctx.data;

    if (ctx.client.isIn(room)) {
      throw new WsException({ message: `Already in ${room}`, code: 'ALREADY_JOINED' });
    }

    ctx.client.join(room);
    ctx.client.broadcast(room, 'joined', { room, user: chatUser(ctx.user).name });

    return { room, members: ctx.namespace.subscriberCount(room) };
  }

  @SubscribeMessage('leave', RoomSchema)
  @UseGuards(InRoomGuard)
  leave(ctx: WsCtx<typeof RoomSchema>) {
    const { room } = ctx.data;

    ctx.client.leave(room);
    ctx.client.broadcast(room, 'left', { room, user: chatUser(ctx.user).name });

    return { room };
  }

  /** Sends to everyone else in the room; the sender gets the stored message as its reply. */
  @SubscribeMessage('say', SendMessageSchema)
  @UseGuards(InRoomGuard)
  say(ctx: WsCtx<typeof SendMessageSchema>) {
    const message = this.chat.record(ctx.data.room, chatUser(ctx.user).name, ctx.data.text);

    ctx.client.broadcast(ctx.data.room, 'said', message);

    return message;
  }

  /** Streams the room's recent messages: one reply per message, then an end marker. */
  @SubscribeMessage('history', RoomSchema)
  @UseGuards(InRoomGuard)
  async *history(ctx: WsCtx<typeof RoomSchema>) {
    for (const message of this.chat.history(ctx.data.room)) {
      if (ctx.signal.aborted) return;

      yield message;
    }
  }

  /** Admins only: sends to every member of the room, sender included. */
  @SubscribeMessage('announce', SendMessageSchema)
  @Roles('admin')
  @UseGuards(RolesGuard)
  announce(ctx: WsCtx<typeof SendMessageSchema>) {
    ctx.namespace.to(ctx.data.room).emit('announcement', ctx.data);
  }
}

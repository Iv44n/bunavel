import { Controller, Get, inject, type Ctx } from 'bunavel';
import { WsServer } from 'bunavel/ws';
import { ChatService } from './chat.service';
import { RoomSchema } from './dto/room.dto';

/** HTTP routes next to the gateway: `WsServer` is injectable anywhere. */
@Controller('/rooms')
export class ChatController {
  private readonly chat = inject(ChatService);
  private readonly ws = inject(WsServer);

  @Get('/:room', { params: RoomSchema })
  room(ctx: Ctx<'/:room', { params: typeof RoomSchema }>) {
    const { room } = ctx.params;

    return {
      room,
      members: this.ws.of('/chat').subscriberCount(room),
      messages: this.chat.history(room).length,
    };
  }
}

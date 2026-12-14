import { Controller, Get, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { RoomParams } from './dto/room.dto';
import { MessagesService } from './messages.service';
import { PresenceService } from './presence.service';

/** A room's state over plain HTTP, for a page that renders before its socket connects. */
@Controller('/rooms')
@UseGuards(AuthGuard)
export class RoomsController {
  private readonly messages = inject(MessagesService);
  private readonly presence = inject(PresenceService);

  @Get('/:room', { params: RoomParams })
  async room(ctx: Ctx<'/:room', { params: typeof RoomParams }>) {
    const { room } = ctx.params;

    return {
      room,
      online: await this.presence.online(room),
      messages: await this.messages.history(room, 50),
    };
  }
}

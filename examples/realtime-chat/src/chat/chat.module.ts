import { Module } from 'bunavel';
import { UsersModule } from '../users/users.module';
import { ChatGateway } from './chat.gateway';
import { ConnectionsService } from './connections.service';
import { MessagesService } from './messages.service';
import { PresenceService } from './presence.service';
import { RoomsController } from './rooms.controller';

@Module({
  imports: [UsersModule],
  controllers: [RoomsController],
  providers: [ChatGateway, MessagesService, PresenceService, ConnectionsService],
})
export class ChatModule {}

import { Module } from 'bunavel';
import { NotesModule } from '../notes/notes.module';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ConversationsStore } from './conversations.store';
import { ChatModel } from './model/chat-model';
import { ScriptedChatModel } from './model/scripted-chat-model';
import { NoteTools } from './tools/note-tools';

@Module({
  imports: [NotesModule],
  controllers: [ChatController],
  providers: [
    ChatService,
    ConversationsStore,
    NoteTools,
    // The model the chat talks to. Bind your provider's ChatModel subclass here instead.
    { provide: ChatModel, useClass: ScriptedChatModel },
  ],
})
export class ChatModule {}

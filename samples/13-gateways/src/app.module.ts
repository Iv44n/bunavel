import { Module } from 'bunavel';
import { ChatModule } from './chat/chat.module';

@Module({ imports: [ChatModule] })
export class AppModule {}

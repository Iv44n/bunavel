import { Module } from 'bunavel';
import { NotesModule } from './notes/notes.module';

// The same root module could also serve HTTP with Bunavel.create(); the CLI boots it without a server.
@Module({
  imports: [NotesModule],
})
export class AppModule {}

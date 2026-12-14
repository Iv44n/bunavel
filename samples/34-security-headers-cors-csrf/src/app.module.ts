import { Module } from 'bunavel';
import { NotesModule } from './notes/notes.module';
import { PagesModule } from './pages/pages.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({ imports: [PagesModule, NotesModule, WebhooksModule] })
export class AppModule {}

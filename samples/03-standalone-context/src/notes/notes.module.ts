import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from 'bunavel';
import { NotesService } from './notes.service';
import { NOTES_FILE, NotesStore } from './notes.store';

@Module({
  providers: [
    {
      provide: NOTES_FILE,
      useFactory: () => process.env.NOTES_FILE ?? join(tmpdir(), 'bunavel-sample-notes.json'),
    },
    NotesStore,
    NotesService,
  ],
  exports: [NotesService],
})
export class NotesModule {}

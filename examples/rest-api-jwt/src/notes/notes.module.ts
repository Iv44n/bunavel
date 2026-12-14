import { Module } from 'bunavel';
import { NotesController } from './notes.controller';
import { NotesService } from './notes.service';

@Module({ controllers: [NotesController], providers: [NotesService] })
export class NotesModule {}

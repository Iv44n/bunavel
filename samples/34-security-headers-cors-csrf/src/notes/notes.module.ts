import { Module } from 'bunavel';
import { NotesController } from './notes.controller';

@Module({ controllers: [NotesController] })
export class NotesModule {}

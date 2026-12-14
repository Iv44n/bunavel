import { Module } from 'bunavel';
import { NotesController } from './notes.controller';
import { NotesService } from './notes.service';

@Module({
  controllers: [NotesController],
  providers: [NotesService],
  // The chat's tools read and write notes through the same service.
  exports: [NotesService],
})
export class NotesModule {}

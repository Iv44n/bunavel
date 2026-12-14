import {
  Controller,
  Delete,
  Get,
  NotFoundException,
  Post,
  UseGuards,
  inject,
  type Ctx,
} from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { ThrottlerGuard } from 'bunavel/throttler';
import { CreateNoteDto, NoteParams, SearchQuery } from './dto/note.dto';
import { NotesService } from './notes.service';

// AuthGuard first: the throttler counts per signed-in user.
@Controller('/notes')
@UseGuards(AuthGuard, ThrottlerGuard)
export class NotesController {
  private readonly notes = inject(NotesService);

  @Post('/', { body: CreateNoteDto })
  create(ctx: Ctx<'/', { body: typeof CreateNoteDto }>) {
    ctx.status(201);

    return this.notes.create(ctx.user!.id, ctx.body);
  }

  @Get('/', { query: SearchQuery })
  findAll(ctx: Ctx<'/', { query: typeof SearchQuery }>) {
    const { q } = ctx.query;

    return q ? this.notes.search(ctx.user!.id, q) : this.notes.findAll(ctx.user!.id);
  }

  @Get('/:id', { params: NoteParams })
  findOne(ctx: Ctx<'/:id', { params: typeof NoteParams }>) {
    const note = this.notes.findOne(ctx.user!.id, ctx.params.id);

    if (!note) throw new NotFoundException('Note not found');

    return note;
  }

  @Delete('/:id', { params: NoteParams })
  remove(ctx: Ctx<'/:id', { params: typeof NoteParams }>) {
    if (!this.notes.remove(ctx.user!.id, ctx.params.id))
      throw new NotFoundException('Note not found');
  }
}

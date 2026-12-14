import { Controller, Delete, Get, NotFoundException, Patch, Post, inject, type Ctx } from 'bunavel';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
} from 'bunavel/openapi';
import {
  CreateNoteDto,
  ListNotesQuery,
  Note,
  NoteParams,
  NotesPage,
  UpdateNoteDto,
} from './dto/note.dto';
import { NotesService } from './notes.service';

/** Every route needs an access token (the global AuthGuard); a user sees only their notes. */
@Controller('/notes')
@ApiTags('Notes')
export class NotesController {
  private readonly notes = inject(NotesService);

  @Get('/', { query: ListNotesQuery })
  @ApiOkResponse({ type: NotesPage })
  list(ctx: Ctx<'/', { query: typeof ListNotesQuery }>) {
    return this.notes.list(ctx.user!.id, ctx.query);
  }

  @Post('/', { body: CreateNoteDto })
  @ApiCreatedResponse({ type: Note })
  async create(ctx: Ctx<'/', { body: typeof CreateNoteDto }>) {
    const note = await this.notes.create(ctx.user!.id, ctx.body);

    ctx.status(201).header('location', `/notes/${note.id}`);

    return note;
  }

  @Get('/:id', { params: NoteParams })
  @ApiOkResponse({ type: Note })
  @ApiNotFoundResponse()
  async findOne(ctx: Ctx<'/:id', { params: typeof NoteParams }>) {
    const note = await this.notes.findOne(ctx.user!.id, ctx.params.id);

    if (!note) throw new NotFoundException('Note not found');

    return note;
  }

  @Patch('/:id', { params: NoteParams, body: UpdateNoteDto })
  @ApiOkResponse({ type: Note })
  @ApiNotFoundResponse()
  async update(ctx: Ctx<'/:id', { params: typeof NoteParams; body: typeof UpdateNoteDto }>) {
    const note = await this.notes.update(ctx.user!.id, ctx.params.id, ctx.body);

    if (!note) throw new NotFoundException('Note not found');

    return note;
  }

  @Delete('/:id', { params: NoteParams })
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  async remove(ctx: Ctx<'/:id', { params: typeof NoteParams }>) {
    if (!(await this.notes.remove(ctx.user!.id, ctx.params.id))) {
      throw new NotFoundException('Note not found');
    }
  }
}

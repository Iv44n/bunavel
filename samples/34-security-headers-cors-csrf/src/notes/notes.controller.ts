import { Controller, Cors, Get, Post, csrfToken, type Ctx } from 'bunavel';
import { CreateNote } from './dto/create-note.dto';

/** The JSON API the SPA calls from its own origin, with cookies. */
@Controller('/api')
export class NotesController {
  private readonly notes: Array<{ id: number; text: string }> = [];

  // The SPA reads its token here (or from the csrf cookie) and sends it as X-CSRF-Token.
  @Get('/csrf')
  token(ctx: Ctx<'/csrf'>) {
    return { token: csrfToken(ctx) };
  }

  @Get('/notes')
  findAll() {
    return this.notes;
  }

  @Post('/notes', { body: CreateNote })
  create(ctx: Ctx<'/notes', { body: typeof CreateNote }>) {
    const note = { id: this.notes.length + 1, text: ctx.body.text };

    this.notes.push(note);
    ctx.status(201);

    return note;
  }

  // Not for other origins: no CORS headers at all, so no other page can read it.
  @Get('/internal')
  @Cors(false)
  internal() {
    return { notes: this.notes.length };
  }
}

import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { CreateSessionDto } from './dto/session.dto';
import { SessionsService } from './sessions.service';

@Controller('/sessions')
export class SessionsController {
  private readonly sessions = inject(SessionsService);

  @Get('/')
  findAll() {
    return this.sessions.findAll();
  }

  @Post('/', { body: CreateSessionDto })
  create(ctx: Ctx<'/', { body: typeof CreateSessionDto }>) {
    ctx.status(201);

    return this.sessions.create(ctx.body);
  }
}

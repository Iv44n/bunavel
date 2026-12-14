import { Controller, Get, Post, Sse, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { ProjectEvents } from '../events/project-events.service';
import { SessionSignals } from '../users/session-signals.service';
import { sessionHash } from '../users/sessions.service';
import { bearerToken } from '../users/utils/bearer-token';
import { CreateProjectDto, ProjectIdParams } from './dto/project.dto';
import { ProjectsService } from './projects.service';

@Controller('/projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  private readonly projects = inject(ProjectsService);
  private readonly events = inject(ProjectEvents);
  private readonly sessions = inject(SessionSignals);

  @Post('/', { body: CreateProjectDto })
  create(ctx: Ctx<'/', { body: typeof CreateProjectDto }>) {
    ctx.status(201);

    return this.projects.create(ctx.user!, ctx.body.name);
  }

  @Get('/')
  list(ctx: Ctx<'/'>) {
    return this.projects.listFor(ctx.user!);
  }

  @Get('/:id', { params: ProjectIdParams })
  get(ctx: Ctx<'/:id', { params: typeof ProjectIdParams }>) {
    return this.projects.get(ctx.params.id, ctx.user!);
  }

  /**
   * The project's live updates as Server-Sent Events. Membership is checked before the stream
   * starts, so an outsider gets an ordinary 404 instead of an empty stream. The stream ends when
   * the client leaves or its session is signed out.
   */
  @Sse('/:id/events', { params: ProjectIdParams, keepAlive: 15_000, retry: 3000 })
  async stream(ctx: Ctx<'/:id/events', { params: typeof ProjectIdParams }>) {
    await this.projects.requireMember(ctx.params.id, ctx.user!.id);

    const signal = this.sessions.watch(sessionHash(bearerToken(ctx.headers)!), ctx.signal);

    return this.toMessages(ctx.params.id, signal);
  }

  private async *toMessages(projectId: number, signal: AbortSignal) {
    for await (const event of this.events.subscribe(projectId, signal)) {
      yield { event: event.type, id: event.id, data: event.data };
    }
  }
}

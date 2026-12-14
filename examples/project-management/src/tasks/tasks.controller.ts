import { Controller, Delete, Get, Patch, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { ProjectIdParams } from '../projects/dto/project.dto';
import { CreateTaskDto, ListTasksQuery, TaskIdParams, UpdateTaskDto } from './dto/task.dto';
import { TasksService } from './tasks.service';

@Controller()
@UseGuards(AuthGuard)
export class TasksController {
  private readonly tasks = inject(TasksService);

  @Post('/projects/:id/tasks', { params: ProjectIdParams, body: CreateTaskDto })
  create(
    ctx: Ctx<'/projects/:id/tasks', { params: typeof ProjectIdParams; body: typeof CreateTaskDto }>,
  ) {
    ctx.status(201);

    return this.tasks.create(ctx.params.id, ctx.user!, ctx.body);
  }

  @Get('/projects/:id/tasks', { params: ProjectIdParams, query: ListTasksQuery })
  list(
    ctx: Ctx<
      '/projects/:id/tasks',
      { params: typeof ProjectIdParams; query: typeof ListTasksQuery }
    >,
  ) {
    return this.tasks.list(ctx.params.id, ctx.user!, ctx.query);
  }

  @Get('/tasks/:id', { params: TaskIdParams })
  get(ctx: Ctx<'/tasks/:id', { params: typeof TaskIdParams }>) {
    return this.tasks.get(ctx.params.id, ctx.user!);
  }

  @Patch('/tasks/:id', { params: TaskIdParams, body: UpdateTaskDto })
  update(ctx: Ctx<'/tasks/:id', { params: typeof TaskIdParams; body: typeof UpdateTaskDto }>) {
    return this.tasks.update(ctx.params.id, ctx.user!, ctx.body);
  }

  @Delete('/tasks/:id', { params: TaskIdParams })
  remove(ctx: Ctx<'/tasks/:id', { params: typeof TaskIdParams }>) {
    return this.tasks.remove(ctx.params.id, ctx.user!);
  }
}

import { Controller, Get, Post, UseGuards, inject, type Ctx } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { PageQuery } from '../common/id.schema';
import { TaskIdParams } from '../tasks/dto/task.dto';
import { CommentsService } from './comments.service';
import { AddCommentDto } from './dto/comment.dto';

@Controller('/tasks/:id/comments')
@UseGuards(AuthGuard)
export class CommentsController {
  private readonly comments = inject(CommentsService);

  @Post('/', { params: TaskIdParams, body: AddCommentDto })
  add(ctx: Ctx<'/', { params: typeof TaskIdParams; body: typeof AddCommentDto }>) {
    ctx.status(201);

    return this.comments.add(ctx.params.id, ctx.user!, ctx.body.body);
  }

  @Get('/', { params: TaskIdParams, query: PageQuery })
  list(ctx: Ctx<'/', { params: typeof TaskIdParams; query: typeof PageQuery }>) {
    return this.comments.list(ctx.params.id, ctx.user!, ctx.query);
  }
}

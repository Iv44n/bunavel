import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { JobNameParams } from './dto/job.dto';
import { JobsService } from './jobs.service';

/** Every scheduled job, decorated or added at runtime. Guard these routes in a real app. */
@Controller('/jobs')
export class JobsController {
  private readonly jobs = inject(JobsService);

  @Get('/')
  list() {
    return this.jobs.list();
  }

  @Post('/:name/run', { params: JobNameParams })
  run(ctx: Ctx<'/:name/run', { params: typeof JobNameParams }>) {
    return this.jobs.run(ctx.params.name);
  }

  @Post('/:name/stop', { params: JobNameParams })
  stop(ctx: Ctx<'/:name/stop', { params: typeof JobNameParams }>) {
    return this.jobs.stop(ctx.params.name);
  }

  @Post('/:name/start', { params: JobNameParams })
  start(ctx: Ctx<'/:name/start', { params: typeof JobNameParams }>) {
    return this.jobs.start(ctx.params.name);
  }
}

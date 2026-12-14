import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { ExportsService } from './exports.service';

@Controller('/exports')
export class ExportsController {
  private readonly exports = inject(ExportsService);

  @Get('/')
  list() {
    return this.exports.runs();
  }

  /** Runs the export now, under the same locks as the scheduled ticks. */
  @Post('/')
  async run(ctx: Ctx) {
    const result = await this.exports.export();

    if (!result) {
      ctx.status(202); // another instance owns it, or a run is still going

      return { skipped: true };
    }

    if (result.status === 'fenced-out') {
      ctx.status(409); // a newer lock holder wrote first

      return { fencedOut: true, fencingToken: result.fencingToken };
    }

    return result.run;
  }
}

import { Controller, Get, inject, type Ctx } from 'bunavel';
import { Public } from 'bunavel/auth';
import { Throttle } from 'bunavel/throttler';
import { LinkParams } from './dto/file.dto';
import { FilesService } from './files.service';
import { downloadResponse } from './utils/download-response.util';

/**
 * Download links: no account needed, the signed token in the URL is the permission. Anyone can
 * call this route, so it has a tighter rate limit of its own.
 */
@Controller('/links')
@Public()
@Throttle({ default: { limit: 30 } })
export class LinksController {
  private readonly files = inject(FilesService);

  @Get('/:token', { params: LinkParams })
  open(ctx: Ctx<'/:token', { params: typeof LinkParams }>) {
    const file = this.files.resolveLink(ctx.params.token);

    return downloadResponse(file, this.files.open(file));
  }
}

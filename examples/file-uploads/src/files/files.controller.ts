import { Controller, Delete, Get, Post, inject, type Ctx } from 'bunavel';
import { FileParams, LinkBody, UploadFiles } from './dto/file.dto';
import { FilesService } from './files.service';
import { downloadResponse } from './utils/download-response.util';

type WithId = { params: typeof FileParams };

/** The signed-in user's files. Every route is behind the global AuthGuard. */
@Controller('/files')
export class FilesController {
  private readonly files = inject(FilesService);

  @Get('/')
  list(ctx: Ctx<'/'>) {
    return this.files.list(ctx.user!.id);
  }

  @Get('/usage')
  usage(ctx: Ctx<'/usage'>) {
    return this.files.usage(ctx.user!.id);
  }

  @Post('/', { files: UploadFiles })
  async upload(ctx: Ctx<'/', { files: typeof UploadFiles }>) {
    ctx.status(201);

    return this.files.upload(ctx.user!.id, ctx.files.file);
  }

  @Get('/:id', { params: FileParams })
  download(ctx: Ctx<'/:id', WithId>) {
    const file = this.files.get(ctx.params.id, ctx.user!.id);

    return downloadResponse(file, this.files.open(file));
  }

  @Delete('/:id', { params: FileParams })
  async remove(ctx: Ctx<'/:id', WithId>) {
    await this.files.remove(ctx.params.id, ctx.user!.id);
    ctx.status(204);
  }

  @Post('/:id/links', { params: FileParams, body: LinkBody })
  createLink(ctx: Ctx<'/:id/links', WithId & { body: typeof LinkBody }>) {
    ctx.status(201);

    return this.files.createLink(ctx.params.id, ctx.user!.id, ctx.body.expiresIn);
  }
}

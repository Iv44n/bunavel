import { Controller, Delete, Get, Post, Put, inject, type Ctx } from 'bunavel';
import { CopyParams, DiskParams, FileParams, PresignQuery } from './dto/file.dto';
import { FilesService } from './files.service';

@Controller('/files')
export class FilesController {
  private readonly files = inject(FilesService);

  @Get('/:disk', { params: DiskParams })
  list(ctx: Ctx<'/:disk', { params: typeof DiskParams }>) {
    return this.files.list(ctx.params.disk);
  }

  // The raw request body is the file, handed to the disk as a Response body.
  @Put('/:disk/:name', { params: FileParams })
  async upload(ctx: Ctx<'/:disk/:name', { params: typeof FileParams }>) {
    ctx.status(201);

    return this.files.save(ctx.params.disk, ctx.params.name, new Response(ctx.req.body));
  }

  // Proxies the bytes. `/url` hands out a signed link instead, which the bucket (on the S3 disk)
  // or StorageModule's route (on the local disk) serves without this controller.
  @Get('/:disk/:name', { params: FileParams })
  async download(ctx: Ctx<'/:disk/:name', { params: typeof FileParams }>) {
    const { body, type } = await this.files.open(ctx.params.disk, ctx.params.name);

    // Uploaded content is served as a download, never rendered as a page of this origin.
    return new Response(body, {
      headers: {
        'content-type': type,
        'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename="${ctx.params.name}"`,
      },
    });
  }

  @Get('/:disk/:name/url', { params: FileParams, query: PresignQuery })
  url(ctx: Ctx<'/:disk/:name/url', { params: typeof FileParams; query: typeof PresignQuery }>) {
    return this.files.presign(ctx.params.disk, ctx.params.name, ctx.query.expiresIn);
  }

  @Post('/:disk/:name/copy/:target', { params: CopyParams })
  copy(ctx: Ctx<'/:disk/:name/copy/:target', { params: typeof CopyParams }>) {
    ctx.status(201);

    return this.files.copy(ctx.params.disk, ctx.params.name, ctx.params.target);
  }

  @Delete('/:disk/:name', { params: FileParams })
  remove(ctx: Ctx<'/:disk/:name', { params: typeof FileParams }>) {
    return this.files.remove(ctx.params.disk, ctx.params.name);
  }
}

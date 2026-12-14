import { Controller, Get, NotFoundException, Post, inject, type Ctx } from 'bunavel';
import { AlbumFiles, PhotoFields, PhotoFiles, PhotoParams } from './dto/upload-photo.dto';
import { PhotosService } from './photos.service';

@Controller('photos')
export class PhotosController {
  private readonly photos = inject(PhotosService);

  @Post('/', { files: PhotoFiles, body: PhotoFields })
  async upload(ctx: Ctx<'/', { files: typeof PhotoFiles; body: typeof PhotoFields }>) {
    const stored = await this.photos.save(ctx.files.photo);

    ctx.status(201);

    return { ...stored, caption: ctx.body.caption, tags: ctx.body.tags ?? [] };
  }

  @Post('/album', { files: AlbumFiles })
  async album(ctx: Ctx<'/album', { files: typeof AlbumFiles }>) {
    const photos = await Promise.all(ctx.files.photos.map((file) => this.photos.save(file)));
    const cover = ctx.files.cover ? await this.photos.save(ctx.files.cover) : undefined;

    ctx.status(201);

    return { photos, cover: cover?.name ?? null };
  }

  @Get('/:name', { params: PhotoParams })
  async download(ctx: Ctx<'/:name', { params: typeof PhotoParams }>) {
    const file = await this.photos.find(ctx.params.name);

    if (!file) throw new NotFoundException(`No photo ${ctx.params.name}`);

    return file;
  }
}

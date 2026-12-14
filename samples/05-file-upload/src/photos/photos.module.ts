import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Module } from 'bunavel';
import { PhotosController } from './photos.controller';
import { PhotosService, UPLOAD_DIR } from './photos.service';

@Module({
  controllers: [PhotosController],
  providers: [
    {
      provide: UPLOAD_DIR,
      useFactory: () => {
        const dir = process.env.UPLOAD_DIR ?? join(tmpdir(), 'bunavel-sample-uploads');

        mkdirSync(dir, { recursive: true });

        return dir;
      },
    },
    PhotosService,
  ],
})
export class PhotosModule {}

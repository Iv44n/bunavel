import { Module } from 'bunavel';
import { PhotosModule } from './photos/photos.module';

@Module({
  imports: [PhotosModule],
})
export class AppModule {}

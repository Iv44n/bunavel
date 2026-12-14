import { Module } from 'bunavel';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { FilesController } from './files.controller';
import { FilesRepository } from './files.repository';
import { FilesService } from './files.service';
import { LinksController } from './links.controller';
import { StaleUploadsSweeper } from './stale-uploads.sweeper';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [FilesController, LinksController],
  providers: [FilesRepository, FilesService, StaleUploadsSweeper],
})
export class FilesModule {}

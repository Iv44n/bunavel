import { Module, type DynamicModule } from 'bunavel';
import { FILES_OPTIONS } from './files.constants';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import type { FilesOptions } from './interfaces/files-options.interface';

@Module({})
export class FilesModule {
  static forRoot(options: FilesOptions): DynamicModule {
    return {
      module: FilesModule,
      controllers: [FilesController],
      providers: [{ provide: FILES_OPTIONS, useValue: options }, FilesService],
      exports: [FilesService],
    };
  }
}

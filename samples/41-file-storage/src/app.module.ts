import type { S3Options } from 'bun';
import { Module, type DynamicModule } from 'bunavel';
import { LocalDisk, StorageModule, type LocalDiskOptions } from 'bunavel/storage';
import { FilesModule } from './files/files.module';

export interface AppOptions {
  /**
   * The `local` disk: its directory (`root`), and the `url` and `secret` its signed URLs are
   * made with. `StorageModule` serves those URLs on the path of `url`.
   */
  local: LocalDiskOptions;
  /** Bun S3 options (endpoint, bucket, keys) for the `s3` disk; without them there is no `s3` disk. */
  s3?: S3Options;
  /** Prepended to every key, so apps sharing a bucket stay apart. */
  keyPrefix?: string;
}

@Module({})
export class AppModule {
  static forRoot({ local, s3, keyPrefix = '' }: AppOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // Named disks: `local` always, `s3` when configured. Storage's own methods use `local`.
        StorageModule.forRoot({
          disks: { local: new LocalDisk(local), ...(s3 && { s3 }) },
          default: 'local',
        }),
        FilesModule.forRoot({ keyPrefix }),
      ],
    };
  }
}

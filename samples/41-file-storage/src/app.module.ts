import type { S3Options } from 'bun';
import { Module, type DynamicModule } from 'bunavel';
import { StorageModule } from 'bunavel/storage';
import { FilesModule } from './files/files.module';
import { LocalDisk } from './storage/local-disk';

export interface AppOptions {
  /** The directory of the `local` disk. */
  localRoot: string;
  /** Bun S3 options (endpoint, bucket, keys) for the `s3` disk; without them there is no `s3` disk. */
  s3?: S3Options;
  /** Prepended to every key, so apps sharing a bucket stay apart. */
  keyPrefix?: string;
}

@Module({})
export class AppModule {
  static forRoot({ localRoot, s3, keyPrefix = '' }: AppOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // Named disks: `local` always, `s3` when configured. Storage's own methods use `local`.
        StorageModule.forRoot({
          disks: { local: new LocalDisk(localRoot), ...(s3 && { s3 }) },
          default: 'local',
        }),
        FilesModule.forRoot({ keyPrefix }),
      ],
    };
  }
}

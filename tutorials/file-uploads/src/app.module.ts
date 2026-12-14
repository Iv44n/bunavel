import { Module, type Application, type DynamicModule } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { StorageModule } from 'bunavel/storage';
import { ThrottlerGuard, ThrottlerModule, minutes } from 'bunavel/throttler';
import type { AppConfig } from './config/app-config';
import { ConfigModule } from './config/config.module';
import { AuthModule } from './auth/auth.module';
import { FilesModule } from './files/files.module';
import { LocalDisk } from './storage/local-disk';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    const { storage } = config;

    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(config),
        // Requests per client IP and route, per minute. Behind proxies, TRUST_PROXY says how many,
        // so the client's address is read from X-Forwarded-For instead of the proxy's.
        ThrottlerModule.forRoot({
          throttlers: [{ ttl: minutes(1), limit: config.rateLimit }],
          trustProxy: config.trustProxy || false,
        }),
        // One disk, `files`: a directory on this machine or an S3 bucket. The code above it is the same.
        StorageModule.forRoot({
          disks: { files: storage.driver === 'local' ? new LocalDisk(storage.root) : storage.s3 },
          default: 'files',
        }),
        AuthModule,
        FilesModule,
      ],
    };
  }
}

/** App-wide setup shared by main.ts and the tests. */
export function configureApp(app: Application): Application {
  // Rate limits first, so guessing tokens or links is slowed down too. Then every route needs a
  // valid bearer token unless it is @Public().
  app.useGlobalGuards(ThrottlerGuard, AuthGuard);

  return app;
}

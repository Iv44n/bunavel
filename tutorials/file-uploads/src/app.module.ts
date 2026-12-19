import { Module, type Application, type DynamicModule } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { LocalDisk, StorageModule } from 'bunavel/storage';
import { ThrottlerGuard, ThrottlerModule, minutes } from 'bunavel/throttler';
import type { AppConfig } from './config/app-config';
import { ConfigModule } from './config/config.module';
import { AuthModule } from './auth/auth.module';
import { FilesModule } from './files/files.module';

/**
 * The key download links are signed with, derived from APP_SECRET: one secret to configure, but
 * links and API tokens never share a key. Rotating APP_SECRET still revokes both.
 */
function linkSecret(secret: string): string {
  return new Bun.CryptoHasher('sha256', secret).update('download-links').digest('hex');
}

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
        // One disk, `files`: a directory on this machine or an S3 bucket. The code above it is
        // the same. The local disk signs download links that StorageModule serves under /links.
        StorageModule.forRoot({
          disks: {
            files:
              storage.driver === 'local'
                ? new LocalDisk({
                    root: storage.root,
                    url: `${config.publicUrl}/links`,
                    secret: linkSecret(config.secret),
                  })
                : storage.s3,
          },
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
  // Rate limits first, so guessing tokens is slowed down too. Then every route needs a valid
  // bearer token unless it is @Public().
  app.useGlobalGuards(ThrottlerGuard, AuthGuard);

  return app;
}

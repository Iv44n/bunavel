import { Module, type DynamicModule } from 'bunavel';
import { LoggerModule, type LoggerModuleOptions } from 'bunavel/logger';
import { AdminModule } from './admin/admin.module';
import { ADMIN_TOKEN, DATABASE_URL } from './app.constants';
import { CatsModule } from './cats/cats.module';
import { HealthController } from './health/health.controller';

/** The app's logging setup; tests merge their capture options over it. */
export const loggerOptions: LoggerModuleOptions = {
  // On every line.
  base: { service: 'cats' },
  // Added to the default redaction (password, token, apiKey, authorization ... keys and texts).
  redact: ['adopter.phone'],
  // Behind a proxy that assigns ids: reuse them, and send the id back on every response.
  requestId: { trustIncoming: true, echo: true },
  // One line per request, with the user agent; /health stays out of the access log.
  accessLog: { http: { userAgent: true, skip: ['/health'] } },
};

export interface AppOptions {
  logger?: LoggerModuleOptions;
  databaseUrl?: string;
  adminToken?: string;
}

/** A development default, refused in production: there ADMIN_TOKEN must be set. */
function adminTokenFromEnv(): string {
  const token = process.env.ADMIN_TOKEN;

  if (token) return token;

  if (process.env.NODE_ENV === 'production') throw new Error('ADMIN_TOKEN must be set');

  return 'dev-admin-token';
}

@Module({})
export class AppModule {
  static forRoot(options: AppOptions = {}): DynamicModule {
    const databaseUrl =
      options.databaseUrl ??
      process.env.DATABASE_URL ??
      'postgres://cats:s3cret@localhost:5432/cats';

    return {
      module: AppModule,
      global: true,
      imports: [
        LoggerModule.forRoot({ ...loggerOptions, ...options.logger }),
        CatsModule,
        AdminModule,
      ],
      controllers: [HealthController],
      providers: [
        { provide: DATABASE_URL, useValue: databaseUrl },
        { provide: ADMIN_TOKEN, useFactory: () => options.adminToken ?? adminTokenFromEnv() },
      ],
      exports: [DATABASE_URL, ADMIN_TOKEN],
    };
  }
}

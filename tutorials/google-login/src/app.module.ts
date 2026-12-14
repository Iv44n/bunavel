import { Module, type Application } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { ConfigModule } from 'bunavel/config';
import { HealthModule, sqlCheck } from 'bunavel/health';
import { OpenApiModule } from 'bunavel/openapi';
import { ScheduleModule } from 'bunavel/schedule';
import { AccountsModule } from './accounts/accounts.module';
import { AppConfig } from './config/app.config';
import { DatabaseModule } from './database/database.module';
import { MigrationsService } from './database/migrations.service';
import { IdentityModule } from './identity/identity.module';
import { NotesModule } from './notes/notes.module';

@Module({
  imports: [
    ConfigModule.forRoot({ load: [AppConfig] }),
    DatabaseModule,
    IdentityModule,
    NotesModule,
    AccountsModule,
    // Runs the hourly cleanup of expired refresh tokens.
    ScheduleModule.forRoot(),
    // GET /health/live and GET /health/ready (503 while Postgres is unreachable).
    HealthModule.forRoot({ checks: [sqlCheck({ name: 'database' })] }),
  ],
  providers: [MigrationsService],
})
export class AppModule {}

/** App-wide setup shared by main.ts and the tests. */
export function configureApp(app: Application): Application {
  // Every route needs a valid access token unless it is marked @Public().
  app.useGlobalGuards(AuthGuard);
  OpenApiModule.setup(app, {
    info: {
      title: 'Notes API',
      version: '1.0.0',
      description: 'Notes behind JWT access tokens, with Google sign-in',
    },
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    security: [{ bearer: [] }],
  });

  return app;
}

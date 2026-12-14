import { Module, type Application } from 'bunavel';
import { AuthGuard, AuthModule, PasswordsModule } from 'bunavel/auth';
import { MailModule, logTransport, resend } from 'bunavel/mail';
import { ThrottlerGuard, ThrottlerModule, minutes } from 'bunavel/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { AuditModule } from './audit/audit.module';
import { appConfig } from './config/app.config';
import { DEFAULT_LIMIT } from './config/rate-limits';
import { DatabaseModule } from './database/database.module';
import { InvitationsModule } from './invitations/invitations.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { ProjectsModule } from './projects/projects.module';
import { SessionsModule } from './sessions/sessions.module';
import { SessionsService } from './sessions/sessions.service';

@Module({
  imports: [
    DatabaseModule,
    PasswordsModule.forRoot(),
    // ctx.user comes from the bearer token, through SessionsService.
    AuthModule.forRootAsync({
      imports: [SessionsModule],
      inject: [SessionsService],
      useFactory: (sessions: SessionsService) => ({
        authenticate: (ctx) => sessions.authenticate(ctx),
      }),
    }),
    MailModule.forRootAsync({
      useFactory: () => {
        const config = appConfig();

        return {
          from: config.mailFrom,
          transport: config.resendApiKey
            ? resend({ apiKey: config.resendApiKey })
            : logTransport({ body: true }), // prints each email, link included
        };
      },
    }),
    ThrottlerModule.forRoot([{ ttl: minutes(1), limit: DEFAULT_LIMIT }]),
    AccountsModule,
    OrganizationsModule,
    InvitationsModule,
    ProjectsModule,
    AuditModule,
  ],
})
export class AppModule {}

/** App-wide setup shared by main.ts and the tests. */
export function configureApp(app: Application): Application {
  // Rate limits first, then: every route needs a signed-in user unless it is @Public().
  app.useGlobalGuards(ThrottlerGuard, AuthGuard);

  return app;
}

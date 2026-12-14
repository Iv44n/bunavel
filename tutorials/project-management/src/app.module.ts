import { Module } from 'bunavel';
import { AuthModule, PasswordsModule } from 'bunavel/auth';
import { ConfigModule } from 'bunavel/config';
import { DrizzleModule } from 'bunavel/drizzle';
import { ScheduleModule } from 'bunavel/schedule';
import { SqlModule } from 'bunavel/sql';
import { ThrottlerModule, minutes } from 'bunavel/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { CommentsModule } from './comments/comments.module';
import { AppConfig } from './config/app.config';
import { dbSchema } from './database/db';
import { EventsModule } from './events/events.module';
import { InvitationsModule } from './invitations/invitations.module';
import { ProjectsModule } from './projects/projects.module';
import { RemindersModule } from './reminders/reminders.module';
import { TasksModule } from './tasks/tasks.module';
import { SessionsService } from './users/sessions.service';
import { UsersModule } from './users/users.module';
import { bearerToken } from './users/utils/bearer-token';

@Module({
  imports: [
    ConfigModule.forRoot({ load: [AppConfig] }),
    SqlModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({ url: config.DATABASE_URL }),
    }),
    // Drizzle runs on SqlModule's pool. The tables come from migrations (`bun run migrate`).
    DrizzleModule.forRoot({ sql: 'default', schema: dbSchema }),
    ScheduleModule.forRoot(),
    PasswordsModule.forRoot(),
    // The session token in `Authorization: Bearer` becomes ctx.user, for AuthGuard.
    AuthModule.forRootAsync({
      imports: [UsersModule],
      inject: [SessionsService],
      useFactory: (sessions: SessionsService) => ({
        authenticate: (ctx) => {
          const token = bearerToken(ctx.headers);

          return token ? sessions.findUser(token) : undefined;
        },
      }),
    }),
    // Counts in memory, per instance. Signed-in callers count per user, the rest per IP.
    ThrottlerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        throttlers: [{ ttl: minutes(1), limit: config.AUTH_RATE_LIMIT }],
        getTracker: (ctx) => (ctx.user ? `user:${ctx.user.id}` : undefined),
        trustProxy: config.TRUST_PROXY || false,
      }),
    }),
    EventsModule,
    AccountsModule,
    ProjectsModule,
    InvitationsModule,
    TasksModule,
    CommentsModule,
    RemindersModule,
  ],
})
export class AppModule {}

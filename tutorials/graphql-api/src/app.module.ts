import { join } from 'node:path';
import { Module } from 'bunavel';
import { AuthModule, PasswordsModule } from 'bunavel/auth';
import { ConfigModule } from 'bunavel/config';
import { GraphQLModule } from 'bunavel/graphql';
import { SqlModule } from 'bunavel/sql';
import { ThrottlerModule, minutes } from 'bunavel/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { CommentsModule } from './comments/comments.module';
import { AppConfig } from './config/app.config';
import { SchemaService } from './database/schema.service';
import { PostsModule } from './posts/posts.module';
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
    PasswordsModule.forRoot(),
    // ctx.user from the bearer token, looked up once per HTTP request and once per WebSocket
    // operation: a token signed out (or expired) stops working on an open socket too.
    AuthModule.forRootAsync({
      imports: [UsersModule],
      inject: [SessionsService],
      useFactory: (sessions: SessionsService) => ({
        authenticate: (ctx) => {
          const token = bearerToken(ctx);

          return token === undefined ? null : sessions.findUser(token);
        },
      }),
    }),
    // Counts in memory, per instance; see the tutorial's last step for several instances.
    ThrottlerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        throttlers: [{ ttl: minutes(1), limit: config.AUTH_RATE_LIMIT }],
        trustProxy: config.TRUST_PROXY || false,
      }),
    }),
    GraphQLModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({
        // Writes the generated SDL next to package.json in development (only when it changed).
        autoSchemaFile: config.NODE_ENV === 'development' && join(import.meta.dir, '../schema.gql'),
        maxDepth: 8,
        maxComplexity: 150,
      }),
    }),
    AccountsModule,
    PostsModule,
    CommentsModule,
  ],
  providers: [SchemaService],
})
export class AppModule {}

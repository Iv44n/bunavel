import { join } from 'node:path';
import { Module } from 'bunavel';
import { PasswordsModule } from 'bunavel/auth';
import { ConfigModule } from 'bunavel/config';
import { GraphQLModule } from 'bunavel/graphql';
import { SqlModule } from 'bunavel/sql';
import { ThrottlerModule, minutes } from 'bunavel/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { CommentsModule } from './comments/comments.module';
import { AppConfig } from './config/app.config';
import { SchemaService } from './database/schema.service';
import { PostsModule } from './posts/posts.module';

@Module({
  imports: [
    ConfigModule.forRoot({ load: [AppConfig] }),
    SqlModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({ url: config.DATABASE_URL }),
    }),
    PasswordsModule.forRoot(),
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

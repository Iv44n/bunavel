import { Module } from 'bunavel';
import { AuthModule } from 'bunavel/auth';
import { ThrottlerModule, minutes } from 'bunavel/throttler';
import { bearerAuthenticator, loadUsers } from './auth/auth.config';
import { ChatModule } from './chat/chat.module';
import { NotesModule } from './notes/notes.module';

@Module({
  imports: [
    // Read when the app starts, so tests can set API_TOKENS first.
    AuthModule.forRootAsync({
      useFactory: () => ({ authenticate: bearerAuthenticator(loadUsers()) }),
    }),
    // 120 requests a minute per signed-in user; chat replies lower it. AuthGuard runs first and
    // refuses requests without a valid token before they are counted.
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: minutes(1), limit: 120 }],
      getTracker: (ctx) => ctx.user?.id,
    }),
    NotesModule,
    ChatModule,
  ],
})
export class AppModule {}

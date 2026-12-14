import { Module, type Application } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';
import { BetterAuthModule } from 'bunavel/auth/better-auth';
import type { Auth } from './auth/auth';
import { AUTH, AuthInstanceModule } from './auth/auth.module';
import { CatsModule } from './cats/cats.module';
import { ProfileModule } from './profile/profile.module';

@Module({
  imports: [
    // Mounts Better Auth at /api/auth and resolves ctx.user from its session cookie.
    BetterAuthModule.forRootAsync({
      imports: [AuthInstanceModule],
      inject: [AUTH],
      useFactory: (auth: Auth) => auth,
    }),
    AuthInstanceModule,
    CatsModule,
    ProfileModule,
  ],
})
export class AppModule {}

/** App-wide setup shared by main.ts and the tests. */
export function configureApp(app: Application): Application {
  // Sessions are cookies, so writes from other sites are refused (see sample 34 for tokens too).
  app.useCsrf();
  // Every route needs a user unless it is @Public().
  app.useGlobalGuards(AuthGuard);

  return app;
}

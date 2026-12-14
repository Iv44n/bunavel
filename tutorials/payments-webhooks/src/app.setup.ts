import type { Application } from 'bunavel';
import { AuthGuard } from 'bunavel/auth';

/** App-wide settings, shared by main.ts and the e2e tests so both run the same app. */
export function setupApp(app: Application): Application {
  // Every route needs a signed-in user unless it is marked @Public().
  app.useGlobalGuards(AuthGuard);

  return app;
}

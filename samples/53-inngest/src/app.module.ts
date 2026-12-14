import { Module } from 'bunavel';
import { InngestModule } from 'bunavel/inngest';
import { events } from './onboarding/onboarding.events';
import { OnboardingModule } from './onboarding/onboarding.module';
import { UsersModule } from './users/users.module';

/**
 * Serves the functions at `/api/inngest` and validates `send()` payloads against `events`. The
 * client reads `INNGEST_DEV=1` for the local dev server, and `INNGEST_SIGNING_KEY` and
 * `INNGEST_EVENT_KEY` in production. Exported so a test can swap it with `overrideModule()`.
 */
export const AppInngestModule = InngestModule.forRoot({ id: 'sample-53-inngest', events });

@Module({ imports: [AppInngestModule, UsersModule, OnboardingModule] })
export class AppModule {}

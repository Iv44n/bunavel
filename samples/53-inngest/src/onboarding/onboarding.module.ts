import { Module } from 'bunavel';
import { MailModule } from '../mail/mail.module';
import { UsersModule } from '../users/users.module';
import { OnboardingFunctions } from './onboarding.functions';

/** InngestModule finds the `@InngestFunction` methods of these providers at boot. */
@Module({ imports: [MailModule, UsersModule], providers: [OnboardingFunctions] })
export class OnboardingModule {}

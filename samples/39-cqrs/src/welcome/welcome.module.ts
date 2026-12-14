import { Module } from 'bunavel';
import { SendWelcomePackHandler } from './commands/send-welcome-pack.handler';
import { WelcomePacksRepository } from './welcome-packs.repository';
import { WelcomeController } from './welcome.controller';
import { WelcomeSagas } from './welcome.sagas';

@Module({
  controllers: [WelcomeController],
  providers: [WelcomePacksRepository, SendWelcomePackHandler, WelcomeSagas],
})
export class WelcomeModule {}

import { inject } from 'bunavel';
import { CommandHandler, type ICommandHandler } from 'bunavel/cqrs';
import { WelcomePacksRepository } from '../welcome-packs.repository';
import { SendWelcomePack } from './send-welcome-pack.command';

@CommandHandler(SendWelcomePack)
export class SendWelcomePackHandler implements ICommandHandler<SendWelcomePack> {
  private readonly packs = inject(WelcomePacksRepository);

  async execute({ catId, owner }: SendWelcomePack) {
    await Bun.sleep(10); // stands in for a courier API call

    this.packs.add({ catId, owner, sentAt: new Date().toISOString() });
  }
}

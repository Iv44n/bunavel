import { Injectable } from 'bunavel';
import { EventStream, Saga } from 'bunavel/cqrs';
import { CatAdopted } from '../cats/events/cat-adopted.event';
import { SendWelcomePack } from './commands/send-welcome-pack.command';

/**
 * Every adoption sends a welcome pack. The cats feature doesn't know about it: the saga turns
 * the CatAdopted event into a SendWelcomePack command, sent through the CommandBus.
 */
@Injectable()
export class WelcomeSagas {
  @Saga()
  adopted = (events: EventStream) =>
    events.ofType(CatAdopted).map((event) => new SendWelcomePack(event.catId, event.owner));
}

import { Injectable } from 'bunavel';
import { OnEvent } from 'bunavel/events';
import type { Adoption, Cat, VetVisit } from '../cats/interfaces/cat.interface';

/** Sends (here: records) a message for some of the cat events. */
@Injectable()
export class NotificationsListener {
  readonly sent: string[] = [];

  @OnEvent('cat.created')
  welcome(cat: Cat) {
    this.sent.push(`${cat.name} is looking for a home`);
  }

  // Async: emitAsync('cat.adopted') in CatsService waits for it before answering.
  @OnEvent('cat.adopted')
  async congratulate({ cat, owner }: Adoption) {
    await Bun.sleep(10); // stands in for an email API call

    this.sent.push(`Congratulations ${owner}, ${cat.name} is yours`);
  }

  // `*` matches one segment: cat.vet.checkup and cat.vet.vaccination, not cat.vet.x.y.
  @OnEvent('cat.vet.*')
  visited({ cat, vet }: VetVisit, event: string | symbol) {
    const kind = String(event).split('.').pop();

    this.sent.push(`${cat.name} had a ${kind} with ${vet}`);
  }
}

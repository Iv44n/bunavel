import { Injectable } from 'bunavel';
import { OnRedisMessage } from 'bunavel/redis';
import {
  CAT_CREATED,
  CAT_DELETED,
  type CatCreatedEvent,
  type CatDeletedEvent,
} from '../cats/cats.events';

export interface ActivityEntry {
  message: string;
  channel: string;
}

/** Keeps the latest cat events heard on Redis, from this instance and any other. */
@Injectable()
export class ActivityService {
  private readonly entries: ActivityEntry[] = [];
  private readonly limit = 50;

  // Subscribed when the app initializes, unsubscribed on shutdown. { json: true } parses the
  // message; the second argument is the channel it came on.
  @OnRedisMessage(CAT_CREATED, { json: true })
  onCreated(cat: CatCreatedEvent, channel: string) {
    this.add({ message: `${cat.name} (#${cat.id}) arrived`, channel });
  }

  @OnRedisMessage(CAT_DELETED, { json: true })
  onDeleted(event: CatDeletedEvent, channel: string) {
    this.add({ message: `cat #${event.id} left`, channel });
  }

  latest(): ActivityEntry[] {
    return [...this.entries];
  }

  private add(entry: ActivityEntry) {
    this.entries.unshift(entry);
    this.entries.length = Math.min(this.entries.length, this.limit);
  }
}

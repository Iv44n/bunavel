import { ConflictException } from 'bunavel';
import { AggregateRoot } from 'bunavel/cqrs';
import { CatAdopted } from '../events/cat-adopted.event';
import { CatRenamed } from '../events/cat-renamed.event';

export type CatEvent = CatAdopted | CatRenamed;

/**
 * The aggregate: methods decide and apply() an event; the on<EventName>() methods change the
 * state. The recorded events are published by commit(), once the handler has saved the cat.
 */
export class Cat extends AggregateRoot<CatEvent> {
  owner: string | undefined;

  constructor(
    readonly id: number,
    public name: string,
  ) {
    super();
  }

  adopt(owner: string) {
    if (this.owner) throw new ConflictException(`${this.name} already has a home`);

    this.apply(new CatAdopted(this.id, owner));
  }

  rename(name: string) {
    if (name === this.name) return;

    this.apply(new CatRenamed(this.id, name));
  }

  onCatAdopted(event: CatAdopted) {
    this.owner = event.owner;
  }

  onCatRenamed(event: CatRenamed) {
    this.name = event.name;
  }
}

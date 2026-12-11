import { describe, expect, test } from 'bun:test';
import { AggregateRoot } from 'bunavel/cqrs';

class Opened {
  constructor(
    readonly id: string,
    readonly owner: string,
  ) {}
}
class Deposited {
  constructor(
    readonly id: string,
    readonly amount: number,
  ) {}
}
type AccountEvent = Opened | Deposited;

class Account extends AggregateRoot<AccountEvent> {
  owner = '';
  balance = 0;
  constructor(readonly id: string) {
    super();
  }
  open(owner: string) {
    this.apply(new Opened(this.id, owner));
  }
  deposit(amount: number) {
    if (amount <= 0) throw new Error('positive amounts only');

    this.apply(new Deposited(this.id, amount));
  }
  onOpened(e: Opened) {
    this.owner = e.owner;
  }
  onDeposited(e: Deposited) {
    this.balance += e.amount;
  }
}

describe('AggregateRoot on its own', () => {
  test('apply() records events and runs on<EventName>', () => {
    const account = new Account('a1');

    account.open('ann');
    account.deposit(5);
    expect(account.owner).toBe('ann');
    expect(account.balance).toBe(5);
    const events = account.getUncommittedEvents();

    expect(events.map((e) => e.constructor.name)).toEqual(['Opened', 'Deposited']);
    events.length = 0; // a copy
    expect(account.getUncommittedEvents()).toHaveLength(2);
  });

  test('commit() before merging publishes nothing but clears; uncommit() drops events', async () => {
    const account = new Account('a1');

    account.deposit(1);
    await account.commit();
    expect(account.getUncommittedEvents()).toEqual([]);
    account.deposit(2);
    account.uncommit();
    expect(account.getUncommittedEvents()).toEqual([]);
    expect(account.balance).toBe(3); // state changes stay: uncommit only drops the events
  });

  test('loadFromHistory() replays without recording', () => {
    const account = new Account('a1');

    account.loadFromHistory([
      new Opened('a1', 'bob'),
      new Deposited('a1', 7),
      new Deposited('a1', 3),
    ]);
    expect(account.owner).toBe('bob');
    expect(account.balance).toBe(10);
    expect(account.getUncommittedEvents()).toEqual([]);
  });

  test('apply options: fromHistory (boolean or object) and skipHandler', () => {
    const account = new Account('a1');

    account.apply(new Deposited('a1', 1), true);
    account.apply(new Deposited('a1', 2), { fromHistory: true });
    expect(account.getUncommittedEvents()).toEqual([]);
    account.apply(new Deposited('a1', 4), { skipHandler: true });
    expect(account.balance).toBe(3);
    expect(account.getUncommittedEvents()).toHaveLength(1);
  });

  test('an event without an on<Name> method is still recorded', () => {
    class Noted {}
    class Notes extends AggregateRoot {
      note() {
        this.apply(new Noted());
      }
    }
    const n = new Notes();

    n.note();
    expect(n.getUncommittedEvents()).toEqual([new Noted()]);
  });

  test('getEventHandler and getEventName can be overridden', () => {
    class Renamed {}
    class Custom extends AggregateRoot {
      seen: string[] = [];
      protected override getEventName(event: object): string {
        return `X${super.getEventName(event)}`;
      }
      onXRenamed() {
        this.seen.push('custom name');
      }
    }
    const c = new Custom();

    c.apply(new Renamed());
    expect(c.seen).toEqual(['custom name']);
  });

  test('internal state stays out of JSON and own keys', () => {
    const account = new Account('a1');

    account.deposit(1);
    expect(JSON.parse(JSON.stringify(account))).toEqual({ id: 'a1', owner: '', balance: 1 });
    expect(Object.keys(account).toSorted()).toEqual(['balance', 'id', 'owner']);
  });

  test('apply() refuses something that is not a class instance', () => {
    const account = new Account('a1');

    expect(() => account.apply({ amount: 1 } as never)).toThrow('must be an instance of a class');
    expect(account.getUncommittedEvents()).toEqual([]);
  });

  test('if publishAll throws, commit() rejects and keeps the batch ahead of newer events', async () => {
    class Flaky extends Account {
      fail = true;
      override publishAll(): unknown {
        if (this.fail) throw new Error('bus down');

        return undefined;
      }
    }
    const account = new Flaky('a1');

    account.deposit(1);
    const pending = account.commit(); // never a sync throw

    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toThrow('bus down');
    account.deposit(2);
    expect(account.getUncommittedEvents().map((e) => (e as Deposited).amount)).toEqual([1, 2]);
    account.fail = false;
    await account.commit();
    expect(account.getUncommittedEvents()).toEqual([]);
  });

  test('a failed batch goes back ahead of events applied while it was publishing', async () => {
    class Reentrant extends Account {
      override publishAll(): unknown {
        this.deposit(9); // applied during the failing publish
        throw new Error('bus down');
      }
    }
    const account = new Reentrant('a1');

    account.deposit(1);
    await expect(account.commit()).rejects.toThrow('bus down');
    expect(account.getUncommittedEvents().map((e) => (e as Deposited).amount)).toEqual([1, 9]);
  });

  test('events applied while a commit is publishing go to the next commit', async () => {
    let inner: Promise<void> | undefined;
    const published: number[][] = [];

    class Busy extends Account {
      override publishAll(events: AccountEvent[]): unknown {
        published.push(events.map((e) => (e as Deposited).amount));

        if (published.length === 1) {
          this.deposit(9); // applied during the first publish
          inner = this.commit();
        }

        return undefined;
      }
    }
    const account = new Busy('a1');

    account.deposit(1);
    await account.commit();
    await inner;
    expect(published).toEqual([[1], [9]]);
  });
});

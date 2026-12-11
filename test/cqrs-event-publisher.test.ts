import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, inject, type Application } from 'bunavel';
import {
  AggregateRoot,
  Command,
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventPublisher,
  EventsHandler,
  type ICommandHandler,
} from 'bunavel/cqrs';

const apps: Application[] = [];

async function start(root: Parameters<typeof Bunavel.create>[0]): Promise<Application> {
  const app = await Bunavel.create(root);

  apps.push(app);
  await app.init();

  return app;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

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

describe('EventPublisher', () => {
  class Bank {
    readonly accounts = new Map<string, Account>();
  }
  class Ledger {
    static entries: string[] = [];
  }
  @EventsHandler(Opened, Deposited)
  class LedgerHandler {
    async handle(e: AccountEvent) {
      await Bun.sleep(1);
      Ledger.entries.push(e instanceof Opened ? `open:${e.owner}` : `deposit:${e.amount}`);
    }
  }
  afterEach(() => {
    Ledger.entries = [];
  });

  class OpenAccount extends Command<Account> {
    constructor(
      readonly id: string,
      readonly owner: string,
    ) {
      super();
    }
  }
  @CommandHandler(OpenAccount)
  class OpenAccountHandler implements ICommandHandler<OpenAccount> {
    private readonly publisher = inject(EventPublisher);
    private readonly bank = inject(Bank);
    async execute({ id, owner }: OpenAccount) {
      const account = this.publisher.mergeObjectContext(new Account(id));

      account.open(owner);
      account.deposit(10);
      this.bank.accounts.set(id, account);
      await account.commit(); // resolves once LedgerHandler handled both events

      return account;
    }
  }

  @Module({
    imports: [CqrsModule.forRoot()],
    providers: [Bank, LedgerHandler, OpenAccountHandler],
  })
  class M {}

  test('mergeObjectContext: commit() publishes the recorded events, in order, once', async () => {
    const app = await start(M);
    const account = await app.get(CommandBus).execute(new OpenAccount('a1', 'ann'));

    expect(account).toBeInstanceOf(Account);
    expect(account.balance).toBe(10);
    expect(Ledger.entries).toEqual(['open:ann', 'deposit:10']);
    await account.commit(); // nothing left
    expect(Ledger.entries).toHaveLength(2);
  });

  test('mergeClassContext: every instance publishes; the class keeps its name and identity', async () => {
    const app = await start(M);
    const Merged = app.get(EventPublisher).mergeClassContext(Account);

    expect(Merged.name).toBe('Account');
    const account = new Merged('a2');

    expect(account).toBeInstanceOf(Account);
    account.open('bob');
    expect(Ledger.entries).toEqual([]); // recorded, not published yet
    await account.commit();
    expect(Ledger.entries).toEqual(['open:bob']);
    expect(() => app.get(EventPublisher).mergeClassContext(null as never)).toThrow(TypeError);
  });

  test('mergeObjectContext adds nothing enumerable: keys, JSON and clones see only state', async () => {
    const app = await start(M);
    const account = app.get(EventPublisher).mergeObjectContext(new Account('a5'));

    expect(Object.keys(account).toSorted()).toEqual(['balance', 'id', 'owner']);
    expect(JSON.parse(JSON.stringify(account))).toEqual({ id: 'a5', owner: '', balance: 0 });
    expect(Object.hasOwn(account, 'publish')).toBe(true); // still merged
    expect(() => structuredClone(account)).not.toThrow();
  });

  test('autoCommit publishes each event as it is applied', async () => {
    const app = await start(M);
    const account = app.get(EventPublisher).mergeObjectContext(new Account('a3'));

    account.autoCommit = true;
    expect(account.autoCommit).toBe(true);
    account.deposit(4);
    expect(account.getUncommittedEvents()).toEqual([]);
    await Bun.sleep(5);
    expect(Ledger.entries).toEqual(['deposit:4']);
  });

  test('a failing event handler does not make commit() reject', async () => {
    class Bad {}
    @EventsHandler(Bad)
    class BadHandler {
      handle() {
        throw new Error('handler down');
      }
    }
    class Thing extends AggregateRoot {
      break() {
        this.apply(new Bad());
      }
    }
    const errors: unknown[] = [];

    @Module({
      imports: [CqrsModule.forRoot({ logger: { error: (_m, e) => errors.push(e) } })],
      providers: [BadHandler],
    })
    class N {}
    const app = await start(N);
    const thing = app.get(EventPublisher).mergeObjectContext(new Thing());

    thing.break();
    expect(await thing.commit()).toBeUndefined();
    expect((errors[0] as Error).message).toBe('handler down');
  });

  test('a domain rule that throws leaves nothing recorded for that call', async () => {
    const app = await start(M);
    const account = app.get(EventPublisher).mergeObjectContext(new Account('a4'));

    expect(() => account.deposit(-1)).toThrow('positive amounts only');
    expect(account.getUncommittedEvents()).toEqual([]);
    await account.commit();
    expect(Ledger.entries).toEqual([]);
  });
});

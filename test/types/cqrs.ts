// Typechecked by tsconfig.types.json: result inference and handler checks in bunavel/cqrs.
import { inject } from 'bunavel';
import {
  AggregateRoot,
  Command,
  CommandBus,
  CommandHandler,
  EventBus,
  EventPublisher,
  EventStream,
  EventsHandler,
  Query,
  QueryBus,
  QueryHandler,
  Saga,
  type ICommandHandler,
  type IEvent,
  type IEventHandler,
  type IQueryHandler,
  type ResultOf,
  UnhandledExceptionBus,
} from 'bunavel/cqrs';

type User = { id: string; email: string };

class CreateUser extends Command<User> {
  constructor(readonly email: string) {
    super();
  }
}
class GetUser extends Query<User | undefined> {
  constructor(readonly id: string) {
    super();
  }
}
class Untyped {
  constructor(readonly n: number) {}
}
class UserCreated {
  constructor(readonly id: string) {}
}
class UserDeleted {
  constructor(readonly id: string) {}
}

type Exact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>(): T | void => undefined;

assert<Exact<ResultOf<CreateUser>, User>>();
assert<Exact<ResultOf<GetUser>, User | undefined>>();
assert<Exact<ResultOf<Untyped>, unknown>>();

export class Service {
  private readonly commands = inject(CommandBus);
  private readonly queries = inject(QueryBus);
  private readonly events = inject(EventBus);

  async run() {
    // execute() infers the declared result.
    const user = await this.commands.execute(new CreateUser('a@b.c'));

    assert<Exact<typeof user, User>>();
    const found = await this.queries.execute(new GetUser('u1'));

    assert<Exact<typeof found, User | undefined>>();

    // Untyped messages resolve to unknown, or to what the caller states.
    const raw = await this.commands.execute(new Untyped(1));

    assert<Exact<typeof raw, unknown>>();
    const stated = await this.commands.execute<number>(new Untyped(1));

    assert<Exact<typeof stated, number>>();

    // @ts-expect-error a typed command's result can't be restated as something else
    await this.commands.execute<string>(new CreateUser('x'));
    // @ts-expect-error the result is User, not string
    const wrong: string = await this.commands.execute(new CreateUser('x'));

    void wrong;
    // @ts-expect-error a query doesn't go through the CommandBus
    await this.commands.execute(new GetUser('u1'));
    // @ts-expect-error a command doesn't go through the QueryBus
    await this.queries.execute(new CreateUser('a@b.c'));
    // @ts-expect-error execute() takes one type argument: the result
    await this.commands.execute<CreateUser, User>(new CreateUser('x'));
    // @ts-expect-error messages are objects
    await this.commands.execute('create-user');
    // @ts-expect-error events are objects too
    await this.events.publish(42);

    const off = inject(UnhandledExceptionBus).subscribe(() => {});

    off();
    off.unsubscribe();

    const done: Promise<void> = this.events.publish(new UserCreated('u1'));

    await done;
    await this.events.publishAll([new UserCreated('u1'), new UserDeleted('u1')]);
  }
}

// Handlers: execute()'s parameter and result are checked against the message.
@CommandHandler(CreateUser)
export class CreateUserHandler implements ICommandHandler<CreateUser> {
  async execute(command: CreateUser): Promise<User> {
    return { id: '1', email: command.email };
  }
}

@QueryHandler(GetUser)
export class GetUserHandler implements IQueryHandler<GetUser> {
  execute(_query: GetUser): User | undefined {
    return undefined; // synchronous results are fine
  }
}

// @ts-expect-error the handler returns a string for a Command<User>
@CommandHandler(CreateUser)
export class WrongResult {
  async execute(_command: CreateUser): Promise<string> {
    return '';
  }
}

// @ts-expect-error execute() takes a different command
@CommandHandler(CreateUser)
export class WrongCommand {
  execute(_command: { other: boolean }): User {
    return { id: '', email: '' };
  }
}

// @ts-expect-error a query handler needs execute()
@QueryHandler(GetUser)
export class NoExecute {
  run() {}
}

// @ts-expect-error a Command<T> can't have a query handler
@QueryHandler(CreateUser)
export class CommandAsQuery {
  execute(_c: CreateUser): User {
    return { id: '', email: '' };
  }
}

// @ts-expect-error a Query<T> can't have a command handler
@CommandHandler(GetUser)
export class QueryAsCommand {
  execute(_q: GetUser): User | undefined {
    return undefined;
  }
}

@CommandHandler(Untyped)
export class AnyResult {
  execute(command: Untyped): number {
    return command.n; // an untyped command's handler may return anything
  }
}

@EventsHandler(UserCreated, UserDeleted)
export class Audit implements IEventHandler<UserCreated | UserDeleted> {
  handle(event: UserCreated | UserDeleted) {
    void event.id;
  }
}

class UserRenamed {
  constructor(
    readonly id: string,
    readonly name: string,
  ) {}
}
// @ts-expect-error handle() must take every listed event, not only UserRenamed
@EventsHandler(UserCreated, UserRenamed)
export class HandlesOne {
  handle(_event: UserRenamed) {}
}

// @ts-expect-error an events handler needs handle()
@EventsHandler(UserCreated)
export class NoHandle {
  execute() {}
}

// Sagas: events in, commands (or nothing) out.
export class Sagas {
  @Saga()
  created = (events: EventStream<IEvent>) =>
    events.ofType(UserCreated).map((e) => {
      assert<Exact<typeof e, UserCreated>>();

      return new GetUser(e.id);
    });

  @Saga()
  async *deleted(events: EventStream<IEvent>) {
    for await (const e of events.ofType(UserCreated, UserDeleted)) {
      assert<Exact<typeof e, UserCreated | UserDeleted>>();
      yield e instanceof UserDeleted ? new CreateUser('again') : undefined;
    }
  }

  @Saga()
  list = () => [new CreateUser('seed')];

  // EventStream's type argument defaults to IEvent.
  @Saga()
  untypedArg = (events: EventStream) => events.ofType(UserDeleted).map(() => undefined);

  // @ts-expect-error a saga returns commands, not a number
  @Saga()
  bad = (_events: EventStream<IEvent>) => 42;

  // @ts-expect-error a saga takes the event stream, not a string
  @Saga()
  wrongInput = (_events: string) => [];
}

// Aggregates and the publisher keep their types.
class Account extends AggregateRoot<UserCreated> {
  onUserCreated(_e: UserCreated) {}
}
export class Accounts {
  private readonly publisher = inject(EventPublisher);
  make() {
    const account = this.publisher.mergeObjectContext(new Account());

    assert<Exact<typeof account, Account>>();
    const Merged = this.publisher.mergeClassContext(Account);

    assert<Exact<typeof Merged, typeof Account>>();
    account.apply(new UserCreated('u1'));
    // @ts-expect-error this aggregate only applies UserCreated
    account.apply(new Untyped(1));
    const committed: Promise<void> = account.commit();

    return committed;
  }
}

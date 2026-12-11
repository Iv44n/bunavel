import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, InjectionToken, Module, inject, type Application } from 'bunavel';
import {
  Command,
  CommandBus,
  CommandHandler,
  CommandHandlerNotFoundError,
  CqrsModule,
  EventBus,
  EventsHandler,
  Query,
  QueryBus,
  QueryHandler,
  QueryHandlerNotFoundError,
  type ICommandHandler,
  type IEventHandler,
  type IQueryHandler,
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

class CreateUser extends Command<{ id: number; email: string }> {
  constructor(readonly email: string) {
    super();
  }
}
class GetUser extends Query<{ id: number; email: string } | undefined> {
  constructor(readonly id: number) {
    super();
  }
}
class UserCreated {
  constructor(readonly id: number) {}
}

class Users {
  readonly rows: Array<{ id: number; email: string }> = [];
}

@CommandHandler(CreateUser)
class CreateUserHandler implements ICommandHandler<CreateUser> {
  private readonly users = inject(Users);
  private readonly events = inject(EventBus);
  async execute(command: CreateUser) {
    const user = { id: this.users.rows.length + 1, email: command.email };

    this.users.rows.push(user);
    await this.events.publish(new UserCreated(user.id));

    return user;
  }
}

@QueryHandler(GetUser)
class GetUserHandler implements IQueryHandler<GetUser> {
  private readonly users = inject(Users);
  execute(query: GetUser) {
    return this.users.rows.find((u) => u.id === query.id);
  }
}

describe('CommandBus and QueryBus', () => {
  test('execute() runs the one handler and resolves with its result', async () => {
    const seen: number[] = [];

    @EventsHandler(UserCreated)
    class Welcome implements IEventHandler<UserCreated> {
      handle(event: UserCreated) {
        seen.push(event.id);
      }
    }
    @Module({
      imports: [CqrsModule.forRoot()],
      providers: [Users, CreateUserHandler, GetUserHandler, Welcome],
    })
    class M {}

    const app = await start(M);
    const user = await app.get(CommandBus).execute(new CreateUser('a@b.c'));

    expect(user).toEqual({ id: 1, email: 'a@b.c' });
    expect(seen).toEqual([1]);
    expect(await app.get(QueryBus).execute(new GetUser(1))).toEqual(user);
    expect(await app.get(QueryBus).execute(new GetUser(9))).toBeUndefined();
  });

  test('handlers in any module are found, and injected from their own module', async () => {
    const TOKEN = new InjectionToken<string>('TOKEN');

    class Ping {}
    @CommandHandler(Ping)
    class PingHandler {
      private readonly value = inject(TOKEN);
      execute() {
        return this.value;
      }
    }
    @Module({ providers: [PingHandler, { provide: TOKEN, useValue: 'feature' }] })
    class Feature {}
    @Module({ imports: [Feature, CqrsModule.forRoot()] })
    class M {}

    const app = await start(M);

    expect(await app.get(CommandBus).execute<string>(new Ping())).toBe('feature');
  });

  test('a sync throw and a rejection both reject execute(); the bus keeps working', async () => {
    class Boom {
      constructor(readonly async: boolean) {}
    }
    @CommandHandler(Boom)
    class BoomHandler {
      calls = 0;
      execute(command: Boom) {
        this.calls++;

        if (command.async) return Promise.reject(new Error('async boom'));

        throw new Error('sync boom');
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [BoomHandler] })
    class M {}

    const app = await start(M);
    const bus = app.get(CommandBus);
    const pending = bus.execute(new Boom(false)); // never throws synchronously

    expect(pending).toBeInstanceOf(Promise);
    await expect(pending).rejects.toThrow('sync boom');
    await expect(bus.execute(new Boom(true))).rejects.toThrow('async boom');
    await Bun.sleep(0);
    expect(app.get(BoomHandler).calls).toBe(2);
  });

  test('a missing handler rejects with a clear error naming the class', async () => {
    class Orphan {}
    class Lost {}
    @Module({ imports: [CqrsModule.forRoot()] })
    class M {}

    const app = await start(M);
    const error = await app
      .get(CommandBus)
      .execute(new Orphan())
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CommandHandlerNotFoundError);
    expect((error as CommandHandlerNotFoundError).command).toBe('Orphan');
    expect((error as Error).message).toContain('@CommandHandler(Orphan)');
    const queryError = await app
      .get(QueryBus)
      .execute(new Lost())
      .catch((e: unknown) => e);

    expect(queryError).toBeInstanceOf(QueryHandlerNotFoundError);
    expect((queryError as Error).message).toContain('@QueryHandler(Lost)');
  });

  test('a command handler is not a query handler (separate registries)', async () => {
    class Both {}
    @CommandHandler(Both)
    class AsCommand {
      execute() {
        return 'command';
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [AsCommand] })
    class M {}
    const app = await start(M);

    expect(await app.get(CommandBus).execute(new Both())).toBe('command');
    await expect(app.get(QueryBus).execute(new Both())).rejects.toBeInstanceOf(
      QueryHandlerNotFoundError,
    );
  });

  test('messages must be class instances', async () => {
    @Module({ imports: [CqrsModule.forRoot()] })
    class M {}
    const app = await start(M);
    const bus = app.get(CommandBus);
    const literal: object = { type: 'x' };

    await expect(bus.execute(literal)).rejects.toThrow('must be an instance of a class');
    await expect(bus.execute(Object.create(null) as object)).rejects.toThrow(TypeError);
    await expect(bus.execute(null as unknown as object)).rejects.toThrow('got null');
    await expect(app.get(QueryBus).execute(42 as unknown as object)).rejects.toThrow('got number');
    expect(() => app.get(EventBus).publish({ plain: true })).toThrow(
      'An event must be an instance of a class',
    );
  });

  test('a subclass is routed by its own class, not its parent', async () => {
    class Base {}
    class Derived extends Base {}
    @CommandHandler(Base)
    class BaseHandler {
      execute() {
        return 'base';
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [BaseHandler] })
    class M {}
    const app = await start(M);

    expect(await app.get(CommandBus).execute(new Base())).toBe('base');
    await expect(app.get(CommandBus).execute(new Derived())).rejects.toBeInstanceOf(
      CommandHandlerNotFoundError,
    );
  });

  test('one class can handle several commands (stacked decorators)', async () => {
    class A {}
    class B {}
    @CommandHandler(A)
    @CommandHandler(B)
    class AB {
      execute(command: A | B) {
        return command instanceof A ? 'a' : 'b';
      }
    }
    @Module({ imports: [CqrsModule.forRoot()], providers: [AB] })
    class M {}
    const app = await start(M);

    expect(await app.get(CommandBus).execute(new A())).toBe('a');
    expect(await app.get(CommandBus).execute(new B())).toBe('b');
  });

  test('useClass, useFactory and useValue providers are discovered; aliases count once', async () => {
    class Viaclass {}
    class ViaFactory {}
    class ViaValue {}
    @CommandHandler(Viaclass)
    class H1 {
      execute() {
        return 1;
      }
    }
    @CommandHandler(ViaFactory)
    class H2 {
      execute() {
        return 2;
      }
    }
    @CommandHandler(ViaValue)
    class H3 {
      execute() {
        return 3;
      }
    }
    const T1 = new InjectionToken<H1>('T1');

    @Module({
      imports: [CqrsModule.forRoot()],
      providers: [
        { provide: T1, useClass: H1 },
        { provide: new InjectionToken('alias'), useExisting: T1 },
        { provide: H2, useFactory: async () => new H2() },
        { provide: new InjectionToken('h3'), useValue: new H3() },
      ],
    })
    class M {}
    const app = await start(M);
    const bus = app.get(CommandBus);

    expect(await bus.execute(new Viaclass())).toBe(1);
    expect(await bus.execute(new ViaFactory())).toBe(2);
    expect(await bus.execute(new ViaValue())).toBe(3);
  });

  test('a subclass of a handler is not a handler unless decorated itself', async () => {
    class Cmd {}
    @CommandHandler(Cmd)
    class Parent {
      execute() {
        return 'parent';
      }
    }
    class Child extends Parent {}
    @Module({ imports: [CqrsModule.forRoot()], providers: [Parent, Child] })
    class M {}
    const app = await start(M); // no duplicate: Child inherits no handler metadata

    expect(await app.get(CommandBus).execute(new Cmd())).toBe('parent');
  });
});

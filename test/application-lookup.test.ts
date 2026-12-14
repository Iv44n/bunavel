// Provider lookup and disposal shared by every application: Bunavel.create(), the testing
// module and the standalone context all have select(), get(token, { strict }) and
// Symbol.asyncDispose; ModuleRef.get() is typed by its `optional` option.
import { describe, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  InjectionToken,
  Module,
  ModuleRef,
  RequestScope,
  Scope,
  inject,
} from 'bunavel';
import { Test } from 'bunavel/testing';

const log: string[] = [];

@Injectable()
class UsersRepo {
  onApplicationShutdown() {
    log.push('UsersRepo.onApplicationShutdown');
  }
}

@Injectable()
class UsersService {
  readonly repo = inject(UsersRepo);
}

/** Exports only UsersService: UsersRepo is internal to it. */
@Module({ providers: [UsersRepo, UsersService], exports: [UsersService] })
class UsersModule {}

@Module({ imports: [UsersModule] })
class AppModule {}

describe('await using', () => {
  test('Bunavel.create() returns an app that closes as the block ends', async () => {
    log.length = 0;

    {
      await using app = await Bunavel.create(AppModule);

      await app.init();
      expect(log).toEqual([]);
    }

    expect(log).toEqual(['UsersRepo.onApplicationShutdown']);
  });

  test('the testing module still closes as the block ends', async () => {
    log.length = 0;

    {
      await using app = await Test.createTestingModule(AppModule).compile();

      app.get(UsersService);
    }

    expect(log).toEqual(['UsersRepo.onApplicationShutdown']);
  });
});

describe('get() and select() on the app', () => {
  test('get() finds a provider the root module cannot see; strict: true only its own', async () => {
    await using app = await Bunavel.create(AppModule);

    expect(app.get(UsersRepo)).toBeInstanceOf(UsersRepo);
    expect(app.get(UsersRepo, { strict: false })).toBe(app.get(UsersService).repo);
    expect(() => app.get(UsersService, { strict: true })).toThrow(/strict: true/);
  });

  test('select(Module).get() looks from inside that module', async () => {
    await using app = await Bunavel.create(AppModule);
    const users = app.select(UsersModule);

    expect(users.get(UsersRepo, { strict: true })).toBe(app.get(UsersService).repo);
    expect(() => app.select(class Other {})).toThrow(/not a module of this app/);
  });

  test('the testing module has them too', async () => {
    await using app = await Test.createTestingModule(AppModule).compile();

    expect(app.select(UsersModule).get(UsersRepo, { strict: true })).toBe(app.get(UsersRepo));
  });

  test('a controller is built in its module with instantiate(), sharing the routes instance', async () => {
    @Controller('users')
    class UsersController {
      readonly users = inject(UsersService);

      @Get()
      list() {
        return 'list';
      }
    }

    @Module({ imports: [UsersModule], controllers: [UsersController] })
    class WithController {}

    await using app = await Test.createTestingModule(WithController).compile();
    const controller = app.select(WithController).moduleRef.instantiate(UsersController);

    expect(controller.users).toBe(app.get(UsersService));
    expect(() => app.get(UsersController)).toThrow(/Cannot find UsersController/);
  });

  test('with useMocker, a provider that is not exported is the real one, not a mock', async () => {
    const MISSING = new InjectionToken<string>('MISSING');

    await using app = await Test.createTestingModule(AppModule)
      .useMocker((token) => (token === MISSING ? 'mocked' : { mock: true }))
      .compile();

    expect(app.get(UsersRepo)).toBe(app.get(UsersService).repo);
    expect(app.get(UsersRepo)).toBeInstanceOf(UsersRepo);
    expect(app.get(MISSING)).toBe('mocked');
  });

  test('with useMocker, get() returns the mock a module was injected with, not another module’s provider', async () => {
    // A injects UsersRepo but can't see it (UsersModule doesn't export it), so it got a mock.
    @Injectable()
    class Reports {
      readonly repo = inject(UsersRepo);
    }

    @Module({ providers: [Reports] })
    class ReportsModule {}

    @Module({ imports: [ReportsModule, UsersModule] })
    class Both {}

    const mock = { mocked: true };

    await using app = await Test.createTestingModule(Both)
      .useMocker((token) => (token === UsersRepo ? mock : undefined))
      .compile();

    expect(app.get(Reports).repo).toBe(mock as never);
    expect(app.get(UsersRepo)).toBe(mock as never);
    // From inside UsersModule, its own provider.
    expect(app.select(UsersModule).get(UsersRepo)).toBeInstanceOf(UsersRepo);
  });
});

describe('resolve() on the app', () => {
  @Injectable({ scope: Scope.REQUEST })
  class Draft {
    static ended = 0;
    onRequestDestroy() {
      Draft.ended++;
    }
  }

  @Module({ providers: [Draft] })
  class DraftsModule {}

  @Module({ imports: [DraftsModule] })
  class DraftsApp {}

  test('finds what get() finds: a request-scoped provider that is not exported', async () => {
    Draft.ended = 0;
    const app = await Bunavel.create(DraftsApp);
    const scope = new RequestScope();

    expect(app.resolve(Draft, scope)).toBe(app.resolve(Draft, scope));
    await scope.end();
    expect(Draft.ended).toBe(1);

    // Without a scope: a fresh one, ended by close().
    expect(app.resolve(Draft)).not.toBe(app.resolve(Draft));
    await app.close();
    expect(Draft.ended).toBe(3);
  });

  test('the testing module with useMocker resolves the real provider, not a mock', async () => {
    await using app = await Test.createTestingModule(DraftsApp)
      .useMocker(() => ({ mocked: true }))
      .compile();

    expect(app.resolve(Draft)).toBeInstanceOf(Draft);
    expect(app.resolve(Draft, new RequestScope())).toBeInstanceOf(Draft);
  });

  test('a token nothing provides asks the mocker once, then is built on its own', async () => {
    class Unlisted {}

    const asked: unknown[] = [];

    await using app = await Test.createTestingModule(DraftsApp)
      .useMocker((token) => void asked.push(token))
      .compile();

    expect(app.resolve(Unlisted)).toBeInstanceOf(Unlisted);
    expect(asked).toEqual([Unlisted]);
  });
});

describe('ModuleRef.get()', () => {
  const NOTHING = new InjectionToken<string>('NOTHING');

  @Injectable()
  class Lookup {
    readonly moduleRef = inject(ModuleRef);
  }

  @Module({ providers: [Lookup, UsersService, UsersRepo] })
  class LookupModule {}

  test('returns T by default (throws when missing), T | undefined with optional: true', async () => {
    await using app = await Bunavel.create(LookupModule);
    const { moduleRef } = app.get(Lookup);

    // Typed T: no `!` needed.
    const service: UsersService = moduleRef.get(UsersService);
    // @ts-expect-error optional: true can return undefined
    const maybe: string = moduleRef.get(NOTHING, { optional: true });
    const optional: string | undefined = moduleRef.get(NOTHING, { optional: true });

    expect(service).toBeInstanceOf(UsersService);
    expect(maybe).toBeUndefined();
    expect(optional).toBeUndefined();
    expect(() => moduleRef.get(NOTHING)).toThrow(/Cannot resolve InjectionToken\(NOTHING\)/);
  });
});

import {
  Bunavel,
  Controller,
  Get,
  inject,
  Injectable,
  Module,
  Post,
  type Application,
  type Ctx,
} from 'bunavel';
import {
  login,
  logout,
  MemorySessionStore,
  Session,
  SessionModule,
  SessionService,
  session,
  type SessionModuleOptions,
} from 'bunavel/session';
import { Browser, CountingStore, SECRET_A } from './session-app';

/** Shared with the routes: a gate a slow route waits on. */
export const t = { gate: undefined as Promise<void> | undefined };

@Injectable()
class Visits {
  private readonly sessions = inject(SessionService);
  async bump(): Promise<number> {
    const s = this.sessions.current<{ visits: number }>();
    const n = ((await s.get('visits')) ?? 0) + 1;

    await s.set('visits', n);

    return n;
  }
}

@Controller('/s')
class Pages {
  private readonly visits = inject(Visits);
  @Session() accessor current!: Session<{ name: string }>;

  @Get('/none')
  none() {
    return 'no session here';
  }
  @Get('/get')
  async get(ctx: Ctx<'/get'>) {
    return (await session(ctx).all()) ?? {};
  }
  @Get('/get-twice')
  async getTwice(ctx: Ctx<'/get-twice'>) {
    const s = session<{ n: number }>(ctx);

    return { a: (await s.get('n')) ?? null, b: (await s.get('n')) ?? null };
  }
  @Post('/set')
  async set(ctx: Ctx<'/set'>) {
    const body = (await ctx.readBody()) as Record<string, unknown>;

    await session<Record<string, unknown>>(ctx).assign(body);

    return { id: session(ctx).id };
  }
  @Post('/regenerate')
  async regenerate(ctx: Ctx<'/regenerate'>) {
    await session(ctx).regenerate();

    return 'ok';
  }
  @Post('/destroy')
  async destroy(ctx: Ctx<'/destroy'>) {
    await session(ctx).destroy();

    return 'bye';
  }
  @Post('/flash')
  async flash(ctx: Ctx<'/flash'>) {
    await session(ctx).flash('info', 'Saved');
    await session(ctx).flash('info', 'Twice');

    return 'ok';
  }
  @Get('/flashes')
  async flashes(ctx: Ctx<'/flashes'>) {
    return session(ctx).flashes('info');
  }
  @Get('/touch')
  async touch(ctx: Ctx<'/touch'>) {
    await session(ctx).get('x' as never);
    session(ctx).touch();

    return 'ok';
  }
  @Post('/visit')
  async visit() {
    return { visits: await this.visits.bump() };
  }
  @Post('/name')
  async name() {
    await this.current.set('name', 'Ada');

    return { name: await this.current.get('name') };
  }
  @Get('/touch-only')
  touchOnly(ctx: Ctx<'/touch-only'>) {
    session(ctx).touch();

    return 'ok';
  }
  @Get('/slow-read')
  async slowRead(ctx: Ctx<'/slow-read'>) {
    const data = await session(ctx).all();

    if (t.gate) await t.gate;

    return data;
  }
  @Post('/slow-write')
  async slowWrite(ctx: Ctx<'/slow-write'>) {
    const s = session<{ n: number }>(ctx);

    await s.get('n');

    if (t.gate) await t.gate;

    await s.set('n', 99);

    return 'ok';
  }
  @Post('/login')
  async signIn(ctx: Ctx<'/login'>) {
    await login(ctx, 'u1');

    return 'in';
  }
  @Post('/logout')
  async signOut(ctx: Ctx<'/logout'>) {
    await logout(ctx);

    return 'out';
  }
  @Post('/destroy-save')
  async destroySave(ctx: Ctx<'/destroy-save'>) {
    await session(ctx).destroy();
    await session(ctx).save();

    return 'x';
  }
  @Post('/regenerate-clean')
  async regenerateClean(ctx: Ctx<'/regenerate-clean'>) {
    await session(ctx).regenerate({ keepData: false });

    return 'ok';
  }
  @Post('/login-flash')
  async loginFlash(ctx: Ctx<'/login-flash'>) {
    await login(ctx, 'u1');
    await session(ctx).flash('info', 'Welcome back');

    return 'in';
  }
  @Post('/regenerate-then')
  async regenerateThen(ctx: Ctx<'/regenerate-then'>) {
    const s = session<Record<string, unknown>>(ctx);
    const { keepData, op } = (await ctx.readBody()) as { keepData: boolean; op: string };

    await s.regenerate({ keepData });

    if (op === 'set') await s.set('b', 2);
    else await s.clear();

    return 'ok';
  }
  @Post('/save-early')
  async saveEarly(ctx: Ctx<'/save-early'>) {
    await session<{ a: number }>(ctx).set('a', 1);
    await session(ctx).save();

    return 'saved';
  }
}

export const apps: Application[] = [];

export async function cleanup(): Promise<void> {
  t.gate = undefined;

  while (apps.length) await apps.pop()!.close();
}

export async function make(options: Partial<SessionModuleOptions> = {}): Promise<{
  app: Application;
  store: CountingStore;
  memory: MemorySessionStore;
  browser: Browser;
}> {
  const memory = new MemorySessionStore();
  const store = new CountingStore(memory);

  @Module({
    imports: [
      SessionModule.forRoot({
        ...(options.secrets ? {} : { secret: SECRET_A }),
        store,
        ...options,
      }),
    ],
    controllers: [Pages],
    providers: [Visits],
  })
  class M {}
  const app = await Bunavel.create(M);

  apps.push(app);

  return { app, store, memory, browser: new Browser(app) };
}

export const post = (b: Browser, path: string, body: unknown = {}) =>
  b.fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

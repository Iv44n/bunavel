/**
 * Work a request starts in the background runs outside its call: a scheduled job, an
 * emitter's listeners, CQRS event handlers and sagas, a WebSocket connection's open. Once
 * the request aborts, none of it is refused, and none of it keeps the request's call.
 */
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  currentCall,
  Get,
  inject,
  Module,
  UseInterceptors,
  type Application,
  type Class,
  type Context,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import {
  Command,
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventsHandler,
  type ICommandHandler,
} from 'bunavel/cqrs';
import { EventEmitter, EventsModule } from 'bunavel/events';
import { ScheduleModule, SchedulerRegistry } from 'bunavel/schedule';
import { WebSocketGateway } from 'bunavel/ws';
import { listenLocal } from './fixtures/listen';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function boot(imports: unknown[], controllers: Class[], providers: Class[] = []) {
  @Module({ imports: imports as Class[], controllers, providers })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);

  return { app, errors };
}

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(10) });
  }
}

/** Where background work runs: 'outside' a call, or in one ('aborted' or 'live'). */
const where = () => {
  const call = currentCall();

  return call === undefined ? 'outside' : call.aborted ? 'aborted' : 'live';
};

test('a job scheduled in a request runs outside it, before and after the request aborts', async () => {
  const runs: string[] = [];

  @Controller('/jobs')
  @UseInterceptors(Deadline)
  class Jobs {
    private readonly registry = inject(SchedulerRegistry);
    @Get('/')
    async add() {
      this.registry.addInterval('tick', 10, () => void runs.push(where())).start();
      await Bun.sleep(40);

      return 'added';
    }
  }
  const { app } = await boot([ScheduleModule.forRoot()], [Jobs]);

  expect((await app.handle('/jobs')).status).toBe(503);
  await Bun.sleep(40);
  app.get(SchedulerRegistry).delete('tick');
  expect(runs.length).toBeGreaterThan(2);
  expect(new Set(runs)).toEqual(new Set(['outside']));
});

test("an emitter's listeners and CQRS event handlers run outside the emitting request", async () => {
  const seen: string[] = [];

  class Placed {}
  class Notify extends Command<void> {}
  @CommandHandler(Notify)
  class NotifyHandler implements ICommandHandler<Notify> {
    execute() {
      seen.push(`command ${where()}`);
    }
  }
  @EventsHandler(Placed)
  class OnPlaced {
    private readonly commands = inject(CommandBus);
    async handle() {
      await Bun.sleep(30); // the request aborted meanwhile
      seen.push(`handler ${where()}`);
      await this.commands.execute(new Notify()); // refused in an aborted call
    }
  }
  @Controller('/events')
  @UseInterceptors(Deadline)
  class Events {
    private readonly emitter = inject(EventEmitter);
    private readonly bus = inject(EventBus);
    @Get('/')
    async emit() {
      this.emitter.emit('placed', {});
      void this.bus.publish(new Placed());
      await Bun.sleep(40);

      return 'emitted';
    }
  }
  const { app, errors } = await boot(
    [EventsModule.forRoot(), CqrsModule.forRoot()],
    [Events],
    [NotifyHandler, OnPlaced],
  );

  app.get(EventEmitter).on('placed', async () => {
    await Bun.sleep(30);
    seen.push(`listener ${where()}`);
  });
  expect((await app.handle('/events')).status).toBe(503);
  await Bun.sleep(60);
  expect(seen.sort()).toEqual(['command outside', 'handler outside', 'listener outside']);
  expect(errors).toEqual([]);
});

test("a gateway's handleConnection runs outside the upgrade request", async () => {
  let seen: string | undefined;

  @WebSocketGateway('/ws')
  class Gateway {
    handleConnection() {
      seen = where();
    }
  }
  const { app } = await boot([], [], [Gateway]);
  const server = await listenLocal(app);
  const ws = new WebSocket(`${server.url.href.replace('http', 'ws')}ws`);

  await new Promise((resolve) => (ws.onopen = resolve));
  await Bun.sleep(10);
  ws.close();
  expect(seen).toBe('outside');
});

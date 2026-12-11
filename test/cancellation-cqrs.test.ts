// Bus dispatch is a checkpoint: an aborted request never runs its next command.
import { afterEach, expect, test } from 'bun:test';
import {
  Bunavel,
  Controller,
  Get,
  inject,
  Module,
  UseInterceptors,
  type Application,
  type Context,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import {
  Command,
  CommandBus,
  CommandHandler,
  CqrsModule,
  type ICommandHandler,
} from 'bunavel/cqrs';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

class Deadline implements Interceptor {
  intercept(_ctx: Context, next: InterceptorNext) {
    return next({ signal: AbortSignal.timeout(20) });
  }
}

class Write extends Command<void> {
  constructor(readonly value: string) {
    super();
  }
}

const written: string[] = [];

@CommandHandler(Write)
class WriteHandler implements ICommandHandler<Write> {
  async execute(command: Write) {
    await Bun.sleep(command.value === 'slow' ? 40 : 0);
    written.push(command.value);
  }
}

@Controller('/cmd')
class Commands {
  private readonly bus = inject(CommandBus);
  @Get('/')
  @UseInterceptors(Deadline)
  async twoCommands() {
    await this.bus.execute(new Write('slow')); // in flight when the abort lands: completes
    await this.bus.execute(new Write('next')); // dispatched after it: refused

    return 'done';
  }
}

test('CommandBus.execute() refuses a command once the call was aborted', async () => {
  @Module({ imports: [CqrsModule.forRoot()], controllers: [Commands], providers: [WriteHandler] })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  const errors: unknown[] = [];

  app.onUnhandledError = (error) => errors.push(error);
  expect((await app.handle('/cmd')).status).toBe(503);
  await Bun.sleep(60);
  expect(written).toEqual(['slow']);
  expect(errors).toEqual([]);
});

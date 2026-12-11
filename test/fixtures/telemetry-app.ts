// The app the TelemetryModule tests run: traced routes, a CQRS handler, a GraphQL resolver,
// a downstream server for fetch, and start() exporting to a fake OTLP collector.
import { Bunavel, Controller, Get, inject, Module, type Application, type Ctx } from 'bunavel';
import {
  Command,
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventsHandler,
  type ICommandHandler,
  type IEventHandler,
} from 'bunavel/cqrs';
import { Args, GraphQLModule, Query, Resolver } from 'bunavel/graphql';
import { Logger, LoggerModule } from 'bunavel/logger';
import { testLoggerOptions } from 'bunavel/logger/testing';
import {
  Span,
  Telemetry,
  TelemetryModule,
  trace,
  type TelemetryModuleOptions,
} from 'bunavel/telemetry';
import { OtlpCollector } from './otlp-collector';

export const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
export const TP = `00-${TRACE}-00f067aa0ba902b7-01`;

export const apps: Application[] = [];
export const stops: Array<() => Promise<void> | void> = [];

export async function cleanup(): Promise<void> {
  for (const app of apps.splice(0)) await app.close();

  for (const stop of stops.splice(0)) await stop();
}

export const downstream = Bun.serve({
  port: 0,
  fetch: (req) =>
    Response.json({
      traceparent: req.headers.get('traceparent'),
      rid: req.headers.get('x-request-id'),
    }),
});
stops.push(() => {});

class Charge extends Command<string> {}
class Charged {}
@CommandHandler(Charge)
class ChargeHandler implements ICommandHandler<Charge> {
  private readonly events = inject(EventBus);
  async execute() {
    await this.events.publish(new Charged());

    return 'charged';
  }
}
@EventsHandler(Charged)
class ChargedHandler implements IEventHandler<Charged> {
  handle() {}
}

class Billing {
  @Span()
  async total(n: number) {
    await Bun.sleep(1);

    return trace.startActiveSpan('billing.inner', (span) => {
      span?.setAttribute('n', n);

      return n * 2;
    });
  }
}

@Controller('/t')
class Traced {
  private readonly logger = inject(Logger).child('Traced');
  private readonly billing = inject(Billing);
  private readonly commands = inject(CommandBus);

  @Get('/users/:id')
  user(ctx: Ctx<'/users/:id'>) {
    this.logger.info('loading');

    return { id: ctx.params.id, active: trace.activeContext() };
  }

  @Get('/boom')
  boom() {
    throw new Error('exploded');
  }

  @Get('/nested')
  async nested() {
    const total = await this.billing.total(21);
    const charged = await this.commands.execute(new Charge());

    return { total, charged };
  }

  @Get('/out')
  async out() {
    const res = await trace.fetch(`http://127.0.0.1:${downstream.port}/x?secret=1`);

    return res.json();
  }
}

@Resolver()
class Hello {
  @Query()
  @Args('name')
  hello(name: string) {
    return `hello ${name}`;
  }
}

export async function start(
  options: TelemetryModuleOptions = {},
  extra: { collector?: OtlpCollector } = {},
): Promise<{ app: Application; collector: OtlpCollector; flush: () => Promise<void> }> {
  const collector = extra.collector ?? new OtlpCollector().start();

  stops.push(() => collector.stop());
  @Module({
    imports: [
      TelemetryModule.forRoot({
        serviceName: 'tests',
        ...options,
        tracing:
          typeof options.tracing === 'object' || options.tracing === undefined
            ? {
                exporter: { endpoint: collector.url },
                batch: { scheduledDelayMillis: 60_000 },
                ...(options.tracing as object),
              }
            : options.tracing,
      }),
      LoggerModule.forRoot(testLoggerOptions({ requestId: { echo: true } })),
      CqrsModule.forRoot(),
      GraphQLModule.forRoot({ typeDefs: ['type Query { hello(name: String!): String! }'] }),
    ],
    controllers: [Traced],
    providers: [Billing, ChargeHandler, ChargedHandler, Hello],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return { app, collector, flush: () => app.get(Telemetry).forceFlush() };
}

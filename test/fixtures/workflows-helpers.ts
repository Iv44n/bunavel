import { Bunavel, Module, type Application, type Class, type Provider } from 'bunavel';
import {
  ManualWorkflowClock,
  WorkflowClient,
  WorkflowWorker,
  WorkflowsModule,
  type WorkflowEvent,
  type WorkflowsModuleOptions,
} from 'bunavel/workflows';

export const quiet = { debug() {}, warn() {}, error() {} };

export interface WorkflowTestApp {
  app: Application;
  client: WorkflowClient;
  worker: WorkflowWorker;
  clock: ManualWorkflowClock;
  events: WorkflowEvent[];
}

const apps: Application[] = [];

/** Close every app booted with `bootWorkflows` (call in afterEach). */
export async function closeWorkflowApps(): Promise<void> {
  while (apps.length) await apps.pop()!.close();
}

/**
 * Boot an app with WorkflowsModule and `providers`. Defaults: in-memory store, a manual clock,
 * no background worker (drive it with `worker.drain()`), quiet logs.
 */
export async function bootWorkflows(
  providers: Array<Provider | Class>,
  options: WorkflowsModuleOptions = {},
  imports: unknown[] = [],
): Promise<WorkflowTestApp> {
  const clock = (options.clock as ManualWorkflowClock | undefined) ?? new ManualWorkflowClock();
  const events: WorkflowEvent[] = [];

  @Module({
    imports: [
      ...(imports as never[]),
      WorkflowsModule.forRoot({
        logger: quiet,
        worker: false,
        clock,
        onEvent: (e) => events.push(e),
        ...options,
      }),
    ],
    providers: providers as Provider[],
  })
  class AppModule {}
  const app = await Bunavel.create(AppModule);

  apps.push(app);
  await app.init();

  return { app, client: app.get(WorkflowClient), worker: app.get(WorkflowWorker), clock, events };
}

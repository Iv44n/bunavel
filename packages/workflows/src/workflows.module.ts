import { Module, type DynamicModule, type Provider, type Token } from '@bunavel/core';
import { WorkflowClient } from './client/workflow.client';
import { WorkflowSchedules } from './client/workflow-schedules';
import { WorkflowEngine } from './engine/workflow-engine';
import type {
  WorkflowsModuleAsyncOptions,
  WorkflowsModuleOptions,
} from './interfaces/module-options.interface';
import type { ResolvedWorkflowsOptions } from './interfaces/resolved-options.interface';
import { SqlWorkflowStore } from './store/sql-workflow-store';
import { resolveOptions } from './utils/resolve-options';
import { WorkflowWorker } from './worker/workflow.worker';
import { WorkflowEvents } from './workflow-events';
import { WorkflowRegistry } from './workflow.registry';
import { WORKFLOWS_OPTIONS } from './workflows.constants';

/** What every app gets from WorkflowsModule (the module is global). */
export const WORKFLOWS_EXPORTS = [
  WorkflowClient,
  WorkflowSchedules,
  WorkflowWorker,
  WorkflowEvents,
  SqlWorkflowStore,
  WORKFLOWS_OPTIONS,
] as const;

/**
 * Durable workflows in the app, state in its own database:
 *
 *   WorkflowsModule.forRoot({ store: { connection: 'main' }, worker: { concurrency: 20 } }),
 *
 * Global: `@Workflow` classes in any module's providers are found at boot; `inject(WorkflowClient)`
 * anywhere starts and controls instances.
 */
@Module({})
export class WorkflowsModule {
  static forRoot(options: WorkflowsModuleOptions = {}): DynamicModule {
    const resolved = resolveOptions(options);

    return WorkflowsModule.build({ useFactory: () => resolved });
  }

  static forRootAsync(options: WorkflowsModuleAsyncOptions): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => WorkflowsModuleOptions | Promise<WorkflowsModuleOptions>;

    return {
      ...WorkflowsModule.build({
        inject: options.inject,
        useFactory: async (...deps: unknown[]) => resolveOptions(await factory(...deps)),
      }),
      imports: options.imports,
    };
  }

  private static build(factory: {
    useFactory: (...deps: never[]) => ResolvedWorkflowsOptions | Promise<ResolvedWorkflowsOptions>;
    inject?: Token[];
  }): DynamicModule {
    const providers: Provider[] = [
      { provide: WORKFLOWS_OPTIONS, ...factory },
      SqlWorkflowStore,
      WorkflowRegistry,
      WorkflowEvents,
      WorkflowEngine,
      WorkflowSchedules,
      WorkflowClient,
      WorkflowWorker,
    ];

    return { module: WorkflowsModule, global: true, providers, exports: [...WORKFLOWS_EXPORTS] };
  }
}

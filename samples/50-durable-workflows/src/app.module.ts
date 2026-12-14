import { Module } from 'bunavel';
import { SqlModule } from 'bunavel/sql';
import { WorkflowsModule } from 'bunavel/workflows';
import { OrdersModule } from './orders/orders.module';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel';

/** Exported so a test can swap them with `overrideModule()`. */
export const DatabaseModule = SqlModule.forRoot(DATABASE_URL);

/**
 * The workflow state (instances, journal, signals, timers) lives in the app's own Postgres, next to
 * the orders table. The worker runs in this process, and the workflow tables are created at boot.
 */
export const OrderWorkflowsModule = WorkflowsModule.forRoot({
  store: {}, // SqlModule's connection
  worker: { concurrency: 10 },
});

@Module({ imports: [DatabaseModule, OrderWorkflowsModule, OrdersModule] })
export class AppModule {}

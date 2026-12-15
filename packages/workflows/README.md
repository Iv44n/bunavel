# @bunavel/workflows

Durable workflows that run inside your app, with state in its own database (Postgres, MySQL or SQLite on Bun.sql): journaled steps with retries and compensation, durable sleeps, signals, child workflows, schedules, concurrency and rate limits, and leased workers.

## Install

```sh
bun add bunavel
```

`bunavel` re-exports it as `bunavel/workflows`. To install it on its own: `bun add @bunavel/workflows @bunavel/core @bunavel/http @bunavel/sql`.

## Example

```ts
import { Module, inject } from 'bunavel';
import { SqlModule } from 'bunavel/sql';
import {
  Workflow,
  WorkflowClient,
  WorkflowsModule,
  type WorkflowContext,
  type WorkflowRunner,
} from 'bunavel/workflows';

@Workflow('order.fulfil')
export class FulfilOrder implements WorkflowRunner<{ id: string }, string> {
  async run(ctx: WorkflowContext, order: { id: string }): Promise<string> {
    const hold = await ctx.step('reserve-stock', () => `hold-${order.id}`);

    return ctx.step('label', () => `label-for-${hold}`);
  }
}

@Module({
  imports: [SqlModule.forRoot(process.env.DATABASE_URL!), WorkflowsModule.forRoot({ store: {} })],
  providers: [FulfilOrder],
})
export class AppModule {}

export class OrdersService {
  private readonly workflows = inject(WorkflowClient);

  place(order: { id: string }) {
    return this.workflows.start(FulfilOrder, order, { id: `order-${order.id}` });
  }
}
```

## Documentation

- [/docs/reliability/durable-workflows](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/reliability/durable-workflows.mdx)

## License

MIT

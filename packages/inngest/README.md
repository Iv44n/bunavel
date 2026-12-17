# @bunavel/inngest

> An internal part of [`bunavel`](../bunavel/README.md), not published on its own: install `bunavel` and import this module from the `bunavel` entry named below.

Inngest durable functions for bunavel: `InngestModule`, `@InngestFunction` on provider methods with dependency injection, typed and validated events, the serve handler mounted on the app or a Connect worker, and a testing helper.

## Install

```sh
bun add bunavel inngest
# only for bunavel/inngest/testing
bun add -d @inngest/test
```

`bunavel` re-exports it as `bunavel/inngest` and `bunavel/inngest/testing`.

## Example

```ts
import { inject } from 'bunavel';
import { eventType, InngestFunction, type InngestContext } from 'bunavel/inngest';
import { z } from 'zod';
import { PaymentsService } from './payments.service';

export const orderPlaced = eventType('shop/order.placed', {
  schema: z.object({ orderId: z.string() }),
});

export class OrdersWorkflow {
  private readonly payments = inject(PaymentsService);

  @InngestFunction({ id: 'process-order', triggers: [orderPlaced], retries: 3 })
  async process({ event, step }: InngestContext<[typeof orderPlaced]>) {
    const charge = await step.run('charge', () => this.payments.charge(event.data.orderId));
    await step.sleep('wait-a-day', '1d');
    return step.run('receipt', () => this.payments.receipt(charge.id));
  }
}
```

## Documentation

- [/docs/application/inngest](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/inngest/index.mdx)
- [/docs/application/inngest/connect](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/inngest/connect.mdx)
- [/docs/application/inngest/testing](https://github.com/faithfulojebiyi/bunavel/blob/main/docs/content/docs/application/inngest/testing.mdx)

## License

MIT

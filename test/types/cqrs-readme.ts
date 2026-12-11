// Typechecked by tsconfig.types.json: the README's CQRS example, verbatim between the
// stubs below, so the documented code compiles.
import { Module, inject } from 'bunavel';
import {
  AggregateRoot,
  Command,
  CommandBus,
  CommandHandler,
  CqrsModule,
  EventBus,
  EventPublisher,
  EventStream,
  EventsHandler,
  Query,
  QueryBus,
  Saga,
  type ICommandHandler,
  type IEventHandler,
} from 'bunavel/cqrs';

// ---- stubs the example assumes ----
type Item = { sku: string; qty: number };
class OrderPaid {
  constructor(readonly orderId: string) {}
}
class ShipOrder {
  constructor(readonly orderId: string) {}
}
class Order extends AggregateRoot {
  readonly id = crypto.randomUUID();
  static create(items: Item[]): Order {
    const order = new Order();

    order.apply(new OrderPlaced(order.id));
    void items;

    return order;
  }
}
class OrderRepository {
  async save(_order: Order): Promise<void> {}
}
declare const commandBus: CommandBus;
declare const queryBus: QueryBus;
declare const eventBus: EventBus;
declare const cart: Item[];

// ---- README example ----
class CreateOrder extends Command<Order> {
  // Command<T>: execute() resolves to T
  constructor(readonly items: Item[]) {
    super();
  }
}
class GetOrder extends Query<Order | undefined> {
  constructor(readonly id: string) {
    super();
  }
}
class OrderPlaced {
  constructor(readonly orderId: string) {}
}

@CommandHandler(CreateOrder)
class CreateOrderHandler implements ICommandHandler<CreateOrder> {
  private readonly publisher = inject(EventPublisher);
  private readonly repo = inject(OrderRepository);
  async execute({ items }: CreateOrder) {
    const order = this.publisher.mergeObjectContext(Order.create(items)); // apply(new OrderPlaced(...))

    await this.repo.save(order);
    await order.commit(); // publishes the recorded events

    return order; // must be an Order: checked against Command<Order>
  }
}

@EventsHandler(OrderPlaced)
class SendReceipt implements IEventHandler<OrderPlaced> {
  async handle(event: OrderPlaced) {
    void event;
  }
}

class Shipping {
  @Saga()
  ship = (events: EventStream) => events.ofType(OrderPaid).map((e) => new ShipOrder(e.orderId));
}

@Module({
  imports: [CqrsModule.forRoot()], // global; forRoot({ logger, shutdownTimeout, sagaQueueWarnAt })
  providers: [CreateOrderHandler, SendReceipt, Shipping],
})
export class OrdersModule {}

// ---- README: async saga setup ----
class SendReminder {
  constructor(readonly orderId: string) {}
}
export class Reminders {
  private async loadRules() {
    return { remind: (_e: OrderPlaced) => true };
  }

  @Saga()
  async *reminders(events: EventStream) {
    const rules = await this.loadRules(); // events published meanwhile are held

    for await (const e of events.ofType(OrderPlaced)) {
      if (rules.remind(e)) yield new SendReminder(e.orderId);
    }
  }
}

export async function run() {
  const order = await commandBus.execute(new CreateOrder(cart)); // Order
  const found = await queryBus.execute(new GetOrder(order.id)); // Order | undefined

  await eventBus.publish(new OrderPlaced(order.id)); // resolves when its handlers settle
  const typed: Order = order;
  const maybe: Order | undefined = found;

  return [typed, maybe];
}

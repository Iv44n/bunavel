import { Injectable, NotFoundException, inject, type OnModuleInit } from 'bunavel';
import { Sql } from 'bunavel/sql';
import { WorkflowClient, WorkflowNotFoundError } from 'bunavel/workflows';
import type { PlaceOrderDto } from './dto/place-order.dto';
import { FulfilOrder } from './fulfil-order.workflow';
import type { Order } from './interfaces/order.interface';
import { Approval } from './order.signals';

/** One workflow instance per order, with a predictable id. */
const workflowId = (orderId: number) => `order-${orderId}`;

@Injectable()
export class OrdersService implements OnModuleInit {
  private readonly sql = inject(Sql);
  private readonly workflows = inject(WorkflowClient);

  /** A real app would run a migration; the workflow tables are created by WorkflowsModule. */
  async onModuleInit() {
    await this.sql`
      create table if not exists orders (
        id serial primary key,
        item text not null,
        quantity int not null,
        amount int not null,
        card text not null,
        created_at timestamptz not null default now()
      )`;
  }

  /**
   * Insert the order and start its fulfilment in one transaction: if the insert rolls back, no
   * workflow exists, and a workflow never runs for an order that wasn't saved.
   */
  async place(dto: PlaceOrderDto): Promise<{ id: number; workflowId: string }> {
    return await this.sql.begin(async (tx) => {
      const [row] = await tx<[{ id: number }]>`insert into orders ${tx(dto)} returning id`;
      const order: Order = { id: row.id, ...dto };
      const { id } = await this.workflows.start(FulfilOrder, order, {
        id: workflowId(order.id),
        transaction: tx,
      });

      return { id: order.id, workflowId: id };
    });
  }

  /** The workflow's state as the API shows it. */
  async status(orderId: number) {
    try {
      const info = await this.workflows.getStatus(workflowId(orderId));

      return {
        id: orderId,
        status: info.status,
        stage: info.customStatus ?? null,
        receipt: info.output ?? null,
        error: info.error?.message ?? null,
      };
    } catch (error) {
      if (error instanceof WorkflowNotFoundError)
        throw new NotFoundException(`Order ${orderId} not found`);

      throw error;
    }
  }

  /** The signal is stored until the workflow takes it; the id makes a retried request a no-op. */
  async review(orderId: number, approved: boolean) {
    await this.status(orderId);

    const { created } = await this.workflows.signal(
      workflowId(orderId),
      Approval,
      { approved },
      { id: `review-${orderId}` },
    );

    return { accepted: created };
  }

  /** Runs the compensations of the finished steps, then ends the instance `cancelled`. */
  async cancel(orderId: number) {
    await this.status(orderId);

    return await this.workflows.cancel(workflowId(orderId), 'cancelled by the customer');
  }
}

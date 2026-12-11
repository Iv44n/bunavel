import '@bunavel/core/internal';
import type { Class } from '@bunavel/core';
import type { WorkflowRunner } from '../interfaces/workflow-context.interface';
import type { WorkflowOptions } from '../interfaces/workflow-options.interface';
import { checkId } from '../utils/identifiers';
import { WORKFLOW_META } from '../workflows.constants';

/** @internal What `@Workflow` records on the class. */
export interface WorkflowMeta {
  readonly name: string;
  readonly options: WorkflowOptions<any>;
}

/**
 * A durable workflow: an injectable class whose `run(ctx, input)` is replayed from the top on
 * every resume, with finished steps answered from the journal.
 *
 *   @Workflow('order.fulfil', { version: 1, timeout: '7d', concurrency: { limit: 5 } })
 *   class FulfilOrder implements WorkflowRunner<Order, Receipt> {
 *     private readonly payments = inject(Payments);
 *     async run(ctx: WorkflowContext, order: Order) {
 *       const charge = await ctx.step('charge', ({ idempotencyKey }) =>
 *         this.payments.charge(order, idempotencyKey), { compensate: (c) => this.payments.refund(c) });
 *       await ctx.sleep('cool-off', '1h');
 *       return { chargeId: charge.id };
 *     }
 *   }
 *
 * Register it as a provider in any module. Instances are started with `WorkflowClient`.
 */
export function Workflow<I = any>(name: string, options: WorkflowOptions<I> = {}) {
  checkId(name, '@Workflow name');

  if (typeof options !== 'object' || options === null)
    throw new TypeError(`@Workflow("${name}"): options must be an object`);

  return (target: Class<WorkflowRunner<I>>, ctx: ClassDecoratorContext): void => {
    if (typeof target.prototype?.run !== 'function')
      throw new TypeError(
        `@Workflow("${name}") on ${target.name}: the class needs a run(ctx, input) method`,
      );

    const meta: WorkflowMeta = { name, options };

    ctx.metadata[WORKFLOW_META] = meta;
  };
}

/** The `@Workflow` of exactly this class (not one inherited from a parent class). */
export function getWorkflowMeta(target: Function): WorkflowMeta | undefined {
  const meta = (target as { [Symbol.metadata]?: Record<symbol, unknown> | null })[Symbol.metadata];

  if (!meta || !Object.hasOwn(meta, WORKFLOW_META)) return undefined;

  return meta[WORKFLOW_META] as WorkflowMeta;
}

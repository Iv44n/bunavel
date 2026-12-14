import { Controller, Delete, Get, Post, UseFilters, inject, type Ctx } from 'bunavel';
import { WebhookDeliveries, WebhookEndpoints } from 'bunavel/webhooks';
import { z } from 'zod';
import { CreateEndpointSchema } from './dto/create-endpoint.dto';
import { WebhooksErrorFilter } from './filters/webhooks-error.filter';

const TenantParams = z.object({ tenant: z.string().min(1).max(64) });
const ItemParams = TenantParams.extend({ id: z.string().min(1).max(64) });
const DeliveryQuery = z.object({ status: z.enum(['pending', 'succeeded', 'failed']).optional() });

/**
 * Partners manage their own endpoints and read their delivery log. Every call is scoped to the
 * tenant, so one partner never sees another's. (A real app takes the tenant from auth.)
 */
@Controller('/partners/:tenant')
@UseFilters(WebhooksErrorFilter)
export class PartnersController {
  private readonly endpoints = inject(WebhookEndpoints);
  private readonly deliveries = inject(WebhookDeliveries);

  /** The secret is shown once, here: the partner verifies our signatures with it. */
  @Post('/endpoints', { params: TenantParams, body: CreateEndpointSchema })
  async subscribe(
    ctx: Ctx<'/endpoints', { params: typeof TenantParams; body: typeof CreateEndpointSchema }>,
  ) {
    const { endpoint, secret } = await this.endpoints.create(
      { tenant: ctx.params.tenant },
      ctx.body,
    );

    ctx.status(201);

    return { id: endpoint.id, url: endpoint.url, eventTypes: endpoint.eventTypes, secret };
  }

  @Get('/endpoints', { params: TenantParams })
  list(ctx: Ctx<'/endpoints', { params: typeof TenantParams }>) {
    return this.endpoints.list({ tenant: ctx.params.tenant });
  }

  @Delete('/endpoints/:id', { params: ItemParams })
  async unsubscribe(ctx: Ctx<'/endpoints/:id', { params: typeof ItemParams }>) {
    await this.endpoints.delete({ tenant: ctx.params.tenant }, ctx.params.id);
    ctx.status(204);
  }

  @Get('/deliveries', { params: TenantParams, query: DeliveryQuery })
  deliveryLog(
    ctx: Ctx<'/deliveries', { params: typeof TenantParams; query: typeof DeliveryQuery }>,
  ) {
    return this.deliveries.list({ tenant: ctx.params.tenant }, { status: ctx.query.status });
  }

  /** The exact body sent, and every attempt. */
  @Get('/deliveries/:id', { params: ItemParams })
  delivery(ctx: Ctx<'/deliveries/:id', { params: typeof ItemParams }>) {
    return this.deliveries.get({ tenant: ctx.params.tenant }, ctx.params.id);
  }

  /** Sends it again now, with the same webhook-id and body. */
  @Post('/deliveries/:id/retry', { params: ItemParams })
  async retry(ctx: Ctx<'/deliveries/:id/retry', { params: typeof ItemParams }>) {
    const requeued = await this.deliveries.retry({ tenant: ctx.params.tenant }, ctx.params.id);

    ctx.status(202);

    return { requeued };
  }
}

import { Controller, Get, Post, inject, type Ctx } from 'bunavel';
import { Outbox, OutboxDeadLetters } from 'bunavel/outbox';
import { DeadLettersQuery, RequeueDto } from './dto/dead-letters.dto';

/** Operator endpoints: the backlog, and the dead letters with a way to send them again. */
@Controller('/outbox')
export class OutboxAdminController {
  private readonly outbox = inject(Outbox);
  private readonly deadLetters = inject(OutboxDeadLetters);

  @Get('/stats')
  async stats() {
    const { pending, inFlight, dead } = await this.outbox.stats();

    return { pending, inFlight, dead };
  }

  @Get('/dead-letters', { query: DeadLettersQuery })
  async list(ctx: Ctx<'/dead-letters', { query: typeof DeadLettersQuery }>) {
    const letters = await this.deadLetters.list({ topic: ctx.query.topic });

    return letters.map(({ id, topic, payload, reason, attempts, lastError }) => ({
      id,
      topic,
      payload,
      reason,
      attempts,
      lastError,
    }));
  }

  /** A requeued message keeps its id, so consumers that already handled it skip it. */
  @Post('/dead-letters/requeue', { body: RequeueDto })
  async requeue(ctx: Ctx<'/dead-letters/requeue', { body: typeof RequeueDto }>) {
    return { requeued: await this.deadLetters.requeue(ctx.body.ids) };
  }
}

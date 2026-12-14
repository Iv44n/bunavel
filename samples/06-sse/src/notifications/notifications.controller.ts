import { Controller, Get, Post, Sse, inject, sse, type Ctx } from 'bunavel';
import { CountdownQuery, PublishDto, StreamQuery } from './dto/notifications.dto';
import { NotificationsHub } from './notifications.hub';

@Controller('notifications')
export class NotificationsController {
  private readonly hub = inject(NotificationsHub);

  @Post('/', { body: PublishDto })
  publish(ctx: Ctx<'/', { body: typeof PublishDto }>) {
    ctx.status(202);

    return this.hub.publish(ctx.body.topic, ctx.body.message);
  }

  /** A live stream: one `notification` event per publish, until the client disconnects. */
  @Sse('stream', { query: StreamQuery, keepAlive: 15_000, retry: 3000 })
  async *stream(ctx: Ctx<'stream', { query: typeof StreamQuery }>) {
    // ctx.signal aborts when the client goes away, which ends the subscription's wait.
    for await (const notification of this.hub.subscribe(ctx.signal)) {
      if (ctx.query.topic && notification.topic !== ctx.query.topic) continue;

      yield { event: 'notification', id: notification.id, data: notification };
    }
  }

  /** A finite stream: counts down, then sends a `done` event and ends. */
  @Sse('countdown', { query: CountdownQuery, keepAlive: false })
  async *countdown(ctx: Ctx<'countdown', { query: typeof CountdownQuery }>) {
    for (let n = ctx.query.from; n > 0; n--) {
      yield { event: 'tick', id: n, data: { n } };
      await Bun.sleep(ctx.query.delay);
    }

    // EventSource drops an event whose data is empty, so `done` carries some.
    yield { event: 'done', data: 'liftoff' };
  }

  /** sse() streams from an ordinary route: here plain strings, one `data:` line each. */
  @Get('/hello')
  hello(ctx: Ctx<'/hello'>) {
    return sse(ctx, ['hello', 'from', 'sse()'], { keepAlive: false });
  }

  @Get('/stats')
  stats() {
    return { subscribers: this.hub.subscriberCount };
  }
}

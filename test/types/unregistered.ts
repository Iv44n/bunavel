// Typechecked by tsconfig.types.json, without any Register augmentation:
// the untyped mode (plain-string abilities, unknown ctx.user) must compile.
import { Controller, Get, type Ctx } from 'bunavel';
import { Can, type Gate } from 'bunavel/auth';
import { HasAdminPermission, HasPermission, currentSession } from 'bunavel/auth/better-auth';
import { EventEmitter, OnEvent } from 'bunavel/events';

@Controller('/x')
export class Untyped {
  @Get('/')
  @Can('anything')
  a(ctx: Ctx<'/'>) {
    const user: unknown = ctx.user;

    return user;
  }

  @Get('/b')
  @Can('post.update', async () => [{ id: 1 }])
  b() {}

  @Get('/d')
  @HasPermission({ anything: ['goes'] })
  @HasAdminPermission({ user: ['ban'] })
  d(ctx: Ctx<'/d'>) {
    const session: unknown = currentSession(ctx);

    return session;
  }

  async c(gate: Gate, ctx: Ctx<'/'>) {
    await gate.authorize(ctx, 'whatever', 1, 'two');
    await gate.allows(ctx, 'no-args');
  }
}

// Events without Register['events']: any name, any payload, listeners pick their type.
export class UntypedEvents {
  @OnEvent('order.created')
  a(order: { id: number }) {
    return order.id;
  }

  @OnEvent(['a', 'b.*'])
  b() {}

  c(events: EventEmitter) {
    events.emit('order.created', { id: 1 });
    events.emit('order.created');
    void events.emitAsync('x', 1);
    events.on('x', (n: number) => n);
  }
}

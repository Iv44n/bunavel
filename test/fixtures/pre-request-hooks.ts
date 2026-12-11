// Shared by the pre-request hook suites: a controller with a guard and an interceptor that
// log, a service reading a tenant from an AsyncLocalStorage, and a logging hook.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  Controller,
  Module,
  UseGuards,
  UseInterceptors,
  inject,
  type CanActivate,
  type Interceptor,
  type InterceptorNext,
} from 'bunavel';
import {
  EventPattern,
  MessagePattern,
  type PreRequestNext,
  type RpcContext,
} from 'bunavel/microservices';

/** What guards, interceptors, handlers and hooks did (suites clear it after each test). */
export const log: string[] = [];

export const tenant = new AsyncLocalStorage<string>();

class Guard implements CanActivate<RpcContext> {
  canActivate() {
    log.push('guard');

    return true;
  }
}
class Around implements Interceptor<RpcContext> {
  async intercept(_ctx: RpcContext, next: InterceptorNext) {
    log.push('interceptor');

    return next();
  }
}

/** A service the handler calls: reads the tenant a hook set, wherever it is called from. */
export class Tenancy {
  current(): string | undefined {
    return tenant.getStore();
  }
}

@Controller()
@UseGuards(Guard)
@UseInterceptors(Around)
class Handlers {
  private readonly tenancy = inject(Tenancy);

  @MessagePattern('who')
  async who() {
    log.push('handler');
    await Bun.sleep(1);

    return { tenant: this.tenancy.current() ?? null };
  }

  @MessagePattern('stream')
  async *stream() {
    for (let i = 0; i < 2; i++) {
      await Bun.sleep(1);
      yield this.tenancy.current() ?? null;
    }
  }

  @EventPattern('seen')
  async seen(_data: unknown, _t: unknown, rpc: RpcContext) {
    await Bun.sleep(1);
    log.push(`event:${this.tenancy.current() ?? '-'}:${rpc.header('x-tenant') ?? '-'}`);
  }
}
@Module({ controllers: [Handlers], providers: [Tenancy] })
export class HandlersModule {}

export const step = (name: string) => async (_ctx: RpcContext, next: PreRequestNext) => {
  log.push(`${name}>`);
  const out = await next();

  log.push(`<${name}`);

  return out;
};

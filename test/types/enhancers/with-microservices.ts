// With `bunavel/microservices` in the program, enhancers for RpcContext (or both contexts) are
// accepted too, and http-only.ts (in the same program, see tsconfig.types.json) still compiles.
import { Bunavel, Controller, Module, UseGuards, type CanActivate, type Context } from 'bunavel';
import {
  MessagePattern,
  RpcContext,
  Transport,
  type MicroserviceApplication,
  type RpcGuard,
} from 'bunavel/microservices';

class RpcOnly implements CanActivate<RpcContext> {
  canActivate(ctx: RpcContext) {
    return ctx.pattern === 'x';
  }
}
class Both implements CanActivate<Context | RpcContext> {
  canActivate(ctx: Context | RpcContext) {
    return !(ctx instanceof RpcContext) || ctx.pattern === 'x';
  }
}

@Controller()
@UseGuards(RpcOnly, Both)
export class Handlers {
  @MessagePattern('x')
  @UseGuards({ canActivate: (ctx) => ctx.req.method === 'GET' })
  x() {}
}

@Module({ controllers: [Handlers] })
class AppModule {}

const app = await Bunavel.create(AppModule);

// @ts-expect-error an RPC guard isn't an HTTP app's global guard
app.useGlobalGuards(RpcOnly);
app.useGlobalGuards(Both);
app.connectMicroservice({ transport: Transport.TCP }).useGlobalGuards(RpcOnly, Both);
const standalone: MicroserviceApplication = await Bunavel.createMicroservice(AppModule, {
  transport: Transport.TCP,
});

standalone.useGlobalGuards(RpcOnly);
export const guard: RpcGuard = new RpcOnly();

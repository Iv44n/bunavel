// A tiny app that test/cli-aot-build.test.ts builds with `bunavel build --aot` and requests: DI,
// decorator metadata, a guard, Standard Schema validation and a gateway, compiled to machine code.
import { z } from 'zod';
import {
  Bunavel,
  Controller,
  Get,
  Injectable,
  Module,
  Post,
  UseGuards,
  inject,
  type CanActivate,
  type Context,
  type Ctx,
} from 'bunavel';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';

@Injectable()
class Greeter {
  greet(name: string) {
    return `Hello, ${name}`;
  }
}

@Injectable()
class DenyHeader implements CanActivate {
  canActivate(ctx: Context) {
    return ctx.headers.get('x-deny') !== '1';
  }
}

const Body = z.object({ n: z.number().int() });

@Controller('/api')
@UseGuards(DenyHeader)
class ApiController {
  private readonly greeter = inject(Greeter);

  @Get('/hello/:name')
  hello(ctx: Ctx<'/hello/:name'>) {
    return { message: this.greeter.greet(ctx.params.name), standalone: Bun.isStandaloneExecutable };
  }

  @Post('/double', { body: Body })
  double(ctx: Ctx<'/double', { body: typeof Body }>) {
    return { n: ctx.body.n * 2 };
  }
}

@WebSocketGateway('/ws')
class EchoGateway {
  @SubscribeMessage('echo')
  echo(ctx: WsCtx) {
    return ctx.data;
  }
}

@Module({ providers: [Greeter, DenyHeader, EchoGateway], controllers: [ApiController] })
class AppModule {}

const app = await Bunavel.create(AppModule);
const server = await app.listen({ port: Number(process.env.PORT ?? 0) });

app.enableShutdownHooks();
console.log(`LISTENING ${server.url.href}`);

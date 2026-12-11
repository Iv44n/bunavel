// A tiny app that test/compile.test.ts builds with `bun build --compile` and requests.
// It covers what a bundle could break: decorator metadata, DI, Standard Schema
// validation, gateways, and static files embedded with `--asset`.
import { join } from 'node:path';
import { z } from 'zod';
import { Bunavel, Controller, Get, Injectable, Module, Post, inject, type Ctx } from 'bunavel';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';

@Injectable()
class Greeter {
  greet(name: string) {
    return `Hello, ${name}`;
  }
}

const Body = z.object({ n: z.number().int() });

@Controller('/api')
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

@Module({ providers: [Greeter, EchoGateway], controllers: [ApiController] })
class AppModule {}

const app = await Bunavel.create(AppModule);

// `--asset ./public` embeds the directory under import.meta.dir in the executable.
app.useStaticAssets(join(import.meta.dir, 'public'), { prefix: '/static' });
const server = await app.listen({ port: Number(process.env.PORT ?? 0) });

app.enableShutdownHooks();
console.log(`LISTENING ${server.url.href}`);

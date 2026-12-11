// bunavel/ws gateway on the app's own Bun.serve: @SubscribeMessage('echo') returns the data,
// which goes back as `{ event: 'echo', data }`.
import { Bunavel, Controller, Get, Module } from 'bunavel';
import { SubscribeMessage, WebSocketGateway, type WsCtx } from 'bunavel/ws';

const PORT = Number(process.env.PORT ?? 4000);

@WebSocketGateway('/ws')
class EchoGateway {
  @SubscribeMessage('echo')
  echo(ctx: WsCtx) {
    return ctx.data;
  }
}

@Controller()
class HealthController {
  @Get('/health')
  health() {
    return 'ok';
  }
}

@Module({ providers: [EchoGateway], controllers: [HealthController] })
class AppModule {}

const app = await Bunavel.create(AppModule);

await app.listen(PORT);

// NestJS 12 gateway on the default HTTP platform (Express). WS=ws uses @nestjs/platform-ws's
// WsAdapter (JSON `{ event, data }` frames, the returned `{ event, data }` sent back as a
// message); WS=socketio uses the default IoAdapter (socket.io, the returned value is the ack).
import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';

const PORT = Number(process.env.PORT ?? 4000);
const SOCKET_IO = process.env.WS === 'socketio';

@WebSocketGateway({ path: '/ws' })
class WsEchoGateway {
  @SubscribeMessage('echo')
  echo(@MessageBody() data: unknown) {
    return { event: 'echo', data };
  }
}

@WebSocketGateway()
class IoEchoGateway {
  @SubscribeMessage('echo')
  echo(@MessageBody() data: unknown) {
    return data;
  }
}

@Controller()
class HealthController {
  @Get('/health')
  health() {
    return 'ok';
  }
}

@Module({
  providers: [SOCKET_IO ? IoEchoGateway : WsEchoGateway],
  controllers: [HealthController],
})
class AppModule {}

const app = await NestFactory.create(AppModule, { logger: false });

if (!SOCKET_IO) app.useWebSocketAdapter(new WsAdapter(app));

await app.listen(PORT, '127.0.0.1');

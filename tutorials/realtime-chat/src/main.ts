import { Bunavel } from 'bunavel';
import { Redis, RedisWsAdapter } from 'bunavel/redis';
import { AppModule } from './app.module';
import { AppConfig } from './config/app.config';
import { RedisKeys } from './redis/redis-keys';

const app = await Bunavel.create(AppModule);

// Relays room broadcasts through Redis, so members connected to other instances get them too.
app.useWebSocketAdapter(
  new RedisWsAdapter(app.get(Redis), { channel: app.get(RedisKeys).wsChannel() }),
);
app.enableShutdownHooks();

const server = await app.listen(app.get(AppConfig).PORT);

console.log(`Chat on ${server.url} (WebSocket: ws://${server.hostname}:${server.port}/chat)`);

import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

app.enableShutdownHooks();

const server = await app.listen({
  port: Number(process.env.PORT ?? 3000),
  // Loopback only unless told otherwise; set HOST=0.0.0.0 in a container.
  hostname: process.env.HOST ?? '127.0.0.1',
});

console.log(`AI chat backend running on ${server.url}`);

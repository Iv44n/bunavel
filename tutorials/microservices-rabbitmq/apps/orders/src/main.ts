import { Bunavel } from 'bunavel';
import { orderEventsServerOptions } from '@app/contracts';
import { AppModule } from './app.module';

const app = await Bunavel.create(AppModule);

// A hybrid app: HTTP for clients, plus a consumer for fulfillment's status events.
app.connectMicroservice(orderEventsServerOptions());
app.enableShutdownHooks();
await app.startAllMicroservices();

const server = await app.listen({
  port: Number(process.env.PORT ?? 3000),
  // Loopback only unless told otherwise; set HOST=0.0.0.0 in a container.
  hostname: process.env.HOST ?? '127.0.0.1',
});

console.log(`Orders API running on ${server.url}`);

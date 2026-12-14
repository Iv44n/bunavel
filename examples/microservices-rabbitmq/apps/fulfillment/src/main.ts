import { Bunavel } from 'bunavel';
import { ordersServerOptions, quotesServerOptions, rmqConfig } from '@app/contracts';
import { FulfillmentModule } from './fulfillment/fulfillment.module';

// The worker serves no HTTP: it consumes two queues, quote requests and orders to ship.
const worker = await Bunavel.create(FulfillmentModule);

worker.connectMicroservice(quotesServerOptions());
worker.connectMicroservice(ordersServerOptions());
worker.enableShutdownHooks();
await worker.startAllMicroservices();

const { quotesQueue, ordersQueue } = rmqConfig();

console.log(`Fulfillment worker consuming ${quotesQueue} and ${ordersQueue}`);

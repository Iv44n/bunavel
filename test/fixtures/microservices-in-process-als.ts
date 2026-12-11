// Run by test/microservices-in-process-edges.test.ts in a child process: the package is first
// loaded by a synchronous require() inside an AsyncLocalStorage context (lazy loading in a
// request or a transaction). Handlers must not be pinned to that context.
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage<string>();
let ms: typeof import('bunavel/microservices') | undefined;

als.run('import-ctx', () => {
  ms = require('bunavel/microservices');
});
const { Bunavel, Controller, Module } = await import('bunavel');
const { createClient, MessagePattern, Transport } = ms!;

@Controller()
class Store {
  @MessagePattern('store')
  store() {
    return als.getStore() ?? null;
  }
}
@Module({ controllers: [Store] })
class AppModule {}

const app = await Bunavel.createMicroservice(AppModule, { transport: Transport.IN_PROCESS });

await app.listen();
const client = createClient({ transport: Transport.IN_PROCESS });

console.log(JSON.stringify(await client.send('store', null)));
await client.close();
await app.close();

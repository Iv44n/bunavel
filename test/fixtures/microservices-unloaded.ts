// Run as its own process by test/microservices-limits.test.ts: the microservices package is
// imported for its types only, so its host is never registered.
import { Bunavel, Module } from 'bunavel';
import type { MicroserviceOptions } from 'bunavel/microservices';

@Module({})
class AppModule {}

const options = { transport: 'tcp' } as unknown as MicroserviceOptions;
const app = await Bunavel.create(AppModule);

try {
  app.connectMicroservice(options);
} catch (error) {
  console.log((error as Error).message);
}

await Bunavel.createMicroservice(AppModule, options).catch((error: Error) =>
  console.log(error.message),
);
await app.close();

import { Bunavel } from 'bunavel';
import { CatsModule } from './cats/cats.module';
import { catsServerOptions } from './config/cats-transport';

const service = await Bunavel.createMicroservice(CatsModule, catsServerOptions());

service.enableShutdownHooks();
await service.listen();

console.log(`Cats service listening on TCP port ${service.port}`);

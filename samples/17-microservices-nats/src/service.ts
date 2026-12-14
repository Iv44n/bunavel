import { Bunavel } from 'bunavel';
import { CatsModule } from './cats/cats.module';
import { catsServerOptions } from './config/cats-transport';

const options = catsServerOptions();
const service = await Bunavel.createMicroservice(CatsModule, options);

service.enableShutdownHooks();
await service.listen();

console.log(`Cats service on ${options.options?.servers}, queue group ${options.options?.queue}`);

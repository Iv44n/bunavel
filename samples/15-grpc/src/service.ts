import { Bunavel } from 'bunavel';
import { heroServerOptions } from './config/hero-transport';
import { HeroesModule } from './heroes/heroes.module';

const service = await Bunavel.createMicroservice(HeroesModule, heroServerOptions());

service.enableShutdownHooks();
await service.listen();

console.log(`Hero gRPC service listening on port ${service.port}`);

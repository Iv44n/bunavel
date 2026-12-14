import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { setupApp } from './app.setup';

const app = setupApp(await Bunavel.create(AppModule));

app.enableShutdownHooks();
// Port: $BUN_PORT, $PORT or $NODE_PORT, else 3000.
const server = await app.listen();

console.log(`Application is running on ${server.url}`);

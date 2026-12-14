import { Bunavel } from 'bunavel';
import { AppModule, configureApp } from './app.module';
import { loadConfig } from './config/app-config';

const config = loadConfig();
const app = configureApp(await Bunavel.create(AppModule.forRoot(config)));

app.enableShutdownHooks();
// Port: $BUN_PORT, $PORT or $NODE_PORT, else 3000.
const server = await app.listen();

console.log(`Listening on ${server.url} (storage: ${config.storage.driver})`);

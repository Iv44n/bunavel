import { Bunavel } from 'bunavel';
import { AppModule, configureApp } from './app.module';
import { AppConfig } from './config/app.config';

const app = configureApp(await Bunavel.create(AppModule));

app.enableShutdownHooks();

const server = await app.listen(app.get(AppConfig).PORT);

console.log(`Catalog API is running on ${server.url}`);

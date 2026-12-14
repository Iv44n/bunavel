import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { AppConfig } from './config/app.config';

const app = await Bunavel.create(AppModule);

app.enableShutdownHooks();

const server = await app.listen(app.get(AppConfig).PORT);

console.log(`Project-management API on ${server.url}`);

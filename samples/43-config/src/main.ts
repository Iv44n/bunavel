import { Bunavel } from 'bunavel';
import { AppModule } from './app.module';
import { AppConfig } from './config';

// Boot stops here with a ConfigValidationError when a variable is missing or invalid.
const app = await Bunavel.create(AppModule.forRoot());
const { PORT, APP_NAME, NODE_ENV } = app.get(AppConfig);

app.enableShutdownHooks();
const server = await app.listen(PORT);

console.log(`sample-43-config: ${APP_NAME} (${NODE_ENV}) listening on ${server.url}`);

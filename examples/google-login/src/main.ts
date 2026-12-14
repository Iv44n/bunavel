import { Bunavel } from 'bunavel';
import { AppModule, configureApp } from './app.module';
import { AppConfig } from './config/app.config';
import { MigrationsService } from './database/migrations.service';

const app = configureApp(await Bunavel.create(AppModule));

if (process.argv[2] === 'migrate') {
  // `bun src/main.ts migrate` (or `bun dist/main.js migrate`): update the schema and exit.
  await app.get(MigrationsService).run();
  await app.close();
  console.log('Database is up to date');
} else {
  app.enableShutdownHooks();

  const server = await app.listen(app.get(AppConfig).PORT);

  console.log(`Notes API is running on ${server.url}`);
}

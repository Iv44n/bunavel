import { Module } from 'bunavel';
import { DrizzleModule } from 'bunavel/drizzle';
import { SqlModule } from 'bunavel/sql';
import { appConfig } from '../config/app.config';
import { dbSchema } from './db';

@Module({
  imports: [
    // The pool. The factory runs at boot, so DATABASE_URL is read then.
    SqlModule.forRootAsync({ useFactory: () => ({ url: appConfig().databaseUrl }) }),
    // Drizzle on that pool, injectable everywhere with @InjectDrizzle(). The tables come from
    // migrations (`bun run migrate`), not from the app's boot.
    DrizzleModule.forRoot({ sql: 'default', schema: dbSchema }),
  ],
})
export class DatabaseModule {}

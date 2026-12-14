import { Module } from 'bunavel';
import { SqlModule } from 'bunavel/sql';
import { appConfig } from '../config/app.config';
import { SchemaService } from './schema.service';

@Module({
  imports: [
    // Global: every module can inject(Sql). The factory runs at boot, so DATABASE_URL is read then.
    SqlModule.forRootAsync({ useFactory: () => ({ url: appConfig().databaseUrl }) }),
  ],
  providers: [SchemaService],
})
export class DatabaseModule {}

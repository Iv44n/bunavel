import { Module } from 'bunavel';
import { SqlModule } from 'bunavel/sql';
import { AppConfig } from '../config/app.config';
import { PgPool } from './pg-pool';

/** Both connections to Postgres, available app-wide. */
@Module({
  imports: [
    SqlModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (config: AppConfig) => ({ url: config.DATABASE_URL }),
    }),
  ],
  providers: [PgPool],
  exports: [PgPool],
  global: true,
})
export class DatabaseModule {}

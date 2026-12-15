import { Module } from 'bunavel';
import { SqlModule } from 'bunavel/sql';
import { loadConfig } from '../config';
import { Migrator } from './migrator';

/** The MySQL pool (global, so feature modules can `inject(Sql)`) and the migrator. */
@Module({
  imports: [SqlModule.forRootAsync({ useFactory: () => loadConfig().database })],
  providers: [Migrator],
  exports: [Migrator],
})
export class DatabaseModule {}

import { Module, type DynamicModule, type ModuleImport } from 'bunavel';
import {
  LocksModule,
  postgresLockStore,
  redisLockStore,
  type LockStore,
  type LockStoreFactory,
} from 'bunavel/locks';
import { RedisModule } from 'bunavel/redis';
import { ScheduleModule } from 'bunavel/schedule';
import { SqlModule } from 'bunavel/sql';
import { DigestModule } from './digest/digest.module';
import { ExportsModule } from './exports/exports.module';
import { InstanceModule } from './instance/instance.module';
import { ReportsModule } from './reports/reports.module';

export interface AppOptions {
  /** Names this instance in responses and logs. */
  instanceId: string;
  /** Keep leases in this Postgres database (table `locks`, created at boot). */
  databaseUrl?: string;
  /** Else in this Redis server, under `keyPrefix`. */
  redisUrl?: string;
  keyPrefix?: string;
  /** Else this store; by default an in-memory one, which only excludes callers in this process. */
  store?: LockStore | LockStoreFactory;
  /** How often the export is scheduled, in ms. Default 5000; 0 schedules nothing. */
  exportEveryMs?: number;
}

@Module({})
export class AppModule {
  static forRoot(options: AppOptions): DynamicModule {
    const { databaseUrl, redisUrl, keyPrefix = 'sample-49:locks:' } = options;
    let imports: ModuleImport[] = [];
    let store = options.store;

    if (databaseUrl) {
      imports = [SqlModule.forRoot(databaseUrl)];
      store = postgresLockStore();
    } else if (redisUrl) {
      imports = [RedisModule.forRoot(redisUrl)];
      store = redisLockStore({ prefix: keyPrefix });
    }

    return {
      module: AppModule,
      imports: [
        ...imports,
        InstanceModule.forRoot(options.instanceId),
        ScheduleModule.forRoot(),
        LocksModule.forRoot({ store }),
        ExportsModule.forRoot(options.exportEveryMs ?? 5_000),
        ReportsModule,
        DigestModule,
      ],
    };
  }
}

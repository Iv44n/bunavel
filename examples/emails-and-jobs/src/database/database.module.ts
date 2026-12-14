import { Module, type DynamicModule } from 'bunavel';
import { DATABASE_PATH } from './database.constants';
import { DatabaseService } from './database.service';

@Module({})
export class DatabaseModule {
  /** Global, so every feature module can inject DatabaseService. */
  static forRoot(path: string): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [{ provide: DATABASE_PATH, useValue: path }, DatabaseService],
      exports: [DatabaseService],
    };
  }
}

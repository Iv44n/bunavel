import { Module } from 'bunavel';
import { DrizzleModule } from 'bunavel/drizzle';
import { SqlModule } from 'bunavel/sql';
import { CatsModule } from './cats/cats.module';
import { dbSchema } from './database/db';
import { SchemaService } from './database/schema.service';
import { OwnersModule } from './owners/owners.module';

@Module({
  imports: [
    // The factory runs at boot, so DATABASE_URL is read when the app starts.
    SqlModule.forRootAsync({
      useFactory: () => ({
        url: process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel',
      }),
    }),
    // Drizzle runs on SqlModule's pool, through its bun-sql driver.
    DrizzleModule.forRoot({ sql: 'default', schema: dbSchema }),
    OwnersModule,
    CatsModule,
  ],
  providers: [SchemaService],
})
export class AppModule {}

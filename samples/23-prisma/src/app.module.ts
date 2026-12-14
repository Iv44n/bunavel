import { Module } from 'bunavel';
import { PrismaModule } from 'bunavel/prisma';
import { SqlModule } from 'bunavel/sql';
import { CatsModule } from './cats/cats.module';
import { PrismaErrors } from './common/prisma-errors';
import { PrismaClient } from './generated/prisma/client';
import { OwnersModule } from './owners/owners.module';

@Module({
  imports: [
    // The factory runs at boot, so DATABASE_URL is read when the app starts.
    SqlModule.forRootAsync({
      useFactory: () => ({
        url: process.env.DATABASE_URL ?? 'postgres://bunavel:bunavel@localhost:5432/bunavel',
      }),
    }),
    // The generated client runs on SqlModule's Bun.sql pool, through the PrismaBunSql adapter.
    PrismaModule.forRoot({ client: PrismaClient, sql: 'default' }),
    OwnersModule,
    CatsModule,
  ],
  providers: [PrismaErrors],
})
export class AppModule {}

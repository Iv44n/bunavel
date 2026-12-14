import { join } from 'node:path';
import { Module } from 'bunavel';
import { GraphQLModule } from 'bunavel/graphql';
import { PrismaModule } from 'bunavel/prisma';
import { PrismaErrors } from './common/prisma-errors';
import { CatsModule } from './cats/cats.module';
import { databaseConfig } from './database/database.config';
import { PrismaClient } from './generated/prisma/client';
import { OwnersModule } from './owners/owners.module';

@Module({
  imports: [
    // Read at boot, not at import. PrismaBunSql gets a pool of its own; `schema` is the
    // Postgres schema Prisma's queries name.
    PrismaModule.forRootAsync({
      useFactory: () => {
        const { url, schema } = databaseConfig();

        return { client: PrismaClient, connection: url, schema };
      },
    }),
    GraphQLModule.forRoot({ autoSchemaFile: join(import.meta.dir, '..', 'schema.gql') }),
    OwnersModule,
    CatsModule,
  ],
  providers: [PrismaErrors],
})
export class AppModule {}

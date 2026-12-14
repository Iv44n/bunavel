import { join } from 'node:path';
import { Module } from 'bunavel';
import { GraphQLModule } from 'bunavel/graphql';
import { CatsModule } from './cats/cats.module';
import { OwnersModule } from './owners/owners.module';

@Module({
  imports: [
    // The generated SDL is written next to the sample, and only when it changed.
    GraphQLModule.forRoot({ autoSchemaFile: join(import.meta.dir, '..', 'schema.gql') }),
    OwnersModule,
    CatsModule,
  ],
})
export class AppModule {}

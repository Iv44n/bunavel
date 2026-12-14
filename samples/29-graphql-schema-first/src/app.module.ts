import { join } from 'node:path';
import { Module } from 'bunavel';
import { GraphQLModule } from 'bunavel/graphql';
import { CatsModule } from './cats/cats.module';
import { OwnersModule } from './owners/owners.module';

@Module({
  imports: [
    GraphQLModule.forRoot({
      // Every .graphql file under src/, absolute so the app boots from any working directory.
      typePaths: [join(import.meta.dir, '**/*.graphql')],
      // Implementations that aren't resolver methods, by type name.
      resolvers: {
        Node: {
          __resolveType: (value) =>
            typeof value === 'object' && value !== null && 'ownerId' in value ? 'Cat' : 'Owner',
        },
      },
    }),
    OwnersModule,
    CatsModule,
  ],
})
export class AppModule {}

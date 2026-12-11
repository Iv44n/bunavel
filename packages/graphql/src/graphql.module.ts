import { Module, type DynamicModule, type ModuleImport, type Token } from '@bunavel/core';
import { GRAPHQL_OPTIONS } from './graphql.constants';
import { GraphQLExplorer } from './graphql.explorer';
import { GraphQLMount } from './graphql.mount';
import { GraphQLSchemaHost } from './graphql-schema.host';
import type { GraphQLModuleOptions } from './interfaces/graphql-module-options.interface';

const providers = [GraphQLExplorer, GraphQLSchemaHost, GraphQLMount];

@Module({})
export class GraphQLModule {
  /**
   * Serves a GraphQL endpoint (default `/graphql`) built from every @Resolver provider of
   * the app. Code-first by default; schema-first with `typeDefs` or `typePaths`. Global:
   * `inject(GraphQLSchemaHost)` anywhere.
   *
   *   GraphQLModule.forRoot({ autoSchemaFile: 'schema.gql', maxDepth: 10 })
   *   GraphQLModule.forRoot({ typePaths: ['src/**\/*.graphql'] })
   */
  static forRoot(options: GraphQLModuleOptions = {}): DynamicModule {
    return {
      module: GraphQLModule,
      global: true,
      providers: [{ provide: GRAPHQL_OPTIONS, useValue: options }, ...providers],
      exports: [GraphQLSchemaHost],
    };
  }

  /**
   * forRoot() with options from other providers:
   *
   *   GraphQLModule.forRootAsync({ inject: [Config], useFactory: (c: Config) => ({ graphiql: c.dev }) })
   */
  static forRootAsync(options: {
    imports?: ModuleImport[];
    inject?: Token[];
    useFactory: (...deps: never[]) => GraphQLModuleOptions | Promise<GraphQLModuleOptions>;
  }): DynamicModule {
    const factory = options.useFactory as (
      ...deps: unknown[]
    ) => GraphQLModuleOptions | Promise<GraphQLModuleOptions>;

    return {
      module: GraphQLModule,
      global: true,
      imports: options.imports ?? [],
      providers: [
        {
          provide: GRAPHQL_OPTIONS,
          inject: options.inject ?? [],
          useFactory: (...deps: unknown[]) => factory(...deps),
        },
        ...providers,
      ],
      exports: [GraphQLSchemaHost],
    };
  }
}

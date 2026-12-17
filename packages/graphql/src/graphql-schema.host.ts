import { inject, ModuleRef } from '@bunavel/core';
import { GlobalEnhancers } from '@bunavel/http/internal';
import type { GraphQLSchema, ValidationRule } from 'graphql';
import {
  assertValidSchema,
  lexicographicSortSchema,
  NoSchemaIntrospectionCustomRule,
  printSchema,
} from './utils/peers';
import { GraphQLEngine } from './execution/graphql-engine';
import { GRAPHQL_OPTIONS } from './graphql.constants';
import { GraphQLExplorer } from './graphql.explorer';
import { buildCodeFirstSchema } from './schema/code-first';
import { buildSchemaFirst, loadTypeDefs } from './schema/schema-first';
import { checkGraphQLVersion } from './utils/graphql-compat';
import { complexityLimit, depthLimit } from './utils/limits.rule';

const production = () => process.env.NODE_ENV === 'production';

/**
 * The app's GraphQL schema, built when the app initializes (`init()`, `listen()` or
 * `handle()`), once global enhancers are known: `inject(GraphQLSchemaHost).schema`, e.g. to
 * print it or run operations with graphql-js directly in a test.
 */
export class GraphQLSchemaHost {
  private readonly options = inject(GRAPHQL_OPTIONS);
  private readonly explorer = inject(GraphQLExplorer);
  private readonly globals = inject(GlobalEnhancers);
  private readonly moduleRef = inject(ModuleRef);
  private built: GraphQLEngine | undefined;

  get schema(): GraphQLSchema {
    return this.engine.schema;
  }

  /** The schema as SDL. */
  printSchema(): string {
    return printSchema(this.schema);
  }

  /** @internal What the transports execute with. */
  get engine(): GraphQLEngine {
    if (!this.built) {
      throw new Error(
        'The GraphQL schema is built when the app initializes: call app.init(), listen() or handle() first',
      );
    }

    return this.built;
  }

  /** Whether WebSocket subscriptions are served (on by default when there is a Subscription type). */
  get subscriptionsEnabled(): boolean {
    const option = this.options.subscriptions;

    if (option === false) return false;

    return option !== undefined || this.schema.getSubscriptionType() != null;
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.built) return;

    checkGraphQLVersion();
    const container = this.moduleRef.container;
    const before = container.instantiated.length;
    const explored = this.explorer.explore();

    // Enhancers built for resolvers only (not for any route) missed the app's lifecycle
    // hooks, which already ran: give them theirs, as route enhancers get them.
    for (const enhancer of explored.enhancers) container.track(enhancer);

    const fresh = container.instantiated.slice(before);

    await runHook(fresh, 'onModuleInit');
    await runHook(fresh, 'onApplicationBootstrap');
    const options = this.options;
    const schemaFirst = options.typeDefs !== undefined || options.typePaths !== undefined;
    let schema = schemaFirst
      ? buildSchemaFirst(await loadTypeDefs(options), explored, options)
      : buildCodeFirstSchema(explored, options);

    if (options.sortSchema) schema = lexicographicSortSchema(schema);

    if (options.transformSchema) schema = options.transformSchema(schema);

    // Fail boot on an invalid schema, rather than every request later.
    assertValidSchema(schema);
    const rules: ValidationRule[] = [];

    if (options.maxDepth !== undefined) rules.push(depthLimit(options.maxDepth));

    if (options.maxComplexity !== undefined) rules.push(complexityLimit(options.maxComplexity));

    if (!(options.introspection ?? !production())) rules.push(NoSchemaIntrospectionCustomRule);

    rules.push(...(options.validationRules ?? []));
    this.built = new GraphQLEngine(schema, options, this.globals, explored.scoped, rules);

    if (options.autoSchemaFile && !schemaFirst) {
      const file = options.autoSchemaFile === true ? 'schema.gql' : options.autoSchemaFile;

      await writeIfChanged(file, printSchema(schema));
    }
  }
}

/** Calls `hook` on each instance that has it, in order. */
async function runHook(instances: unknown[], hook: string): Promise<void> {
  for (const instance of instances) {
    const fn = (instance as Record<string, unknown> | null)?.[hook];

    if (typeof fn === 'function') await fn.call(instance);
  }
}

/** Writes only on a change, so `bun --watch` isn't restarted by its own output. */
async function writeIfChanged(path: string, content: string): Promise<void> {
  const file = Bun.file(path);
  const text = `${content}\n`;

  if ((await file.exists()) && (await file.text()) === text) return;

  await Bun.write(path, text);
}

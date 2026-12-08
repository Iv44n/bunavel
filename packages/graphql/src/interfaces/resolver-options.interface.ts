import type { StandardSchemaV1 } from '@bunavel/core';
import type { GraphQLResolveInfo } from 'graphql';
import type { GraphQLContext } from './graphql-context.interface';
import type { BaseTypeOptions, TypeInput } from './type-options.interface';

export interface OperationOptions extends BaseTypeOptions {
  /** The field's name in the schema (default: the method name). */
  name?: string;
  deprecationReason?: string;
  /** This field's cost for `maxComplexity` (default 1). */
  complexity?: number;
  /** The type, when not given as the first argument. */
  type?: TypeInput;
}

export interface SubscriptionOptions<P = any> extends OperationOptions {
  /** Drop events this subscriber shouldn't see; runs for each event and subscriber. */
  filter?: (
    payload: P,
    args: Record<string, unknown>,
    context: GraphQLContext,
  ) => boolean | Promise<boolean>;
  /**
   * Turn an event into the field's value. Default: `payload[fieldName]` when the payload has
   * that property (`pubSub.publish('x', { commentAdded })`), else the payload itself.
   */
  resolve?: (
    payload: P,
    args: Record<string, unknown>,
    context: GraphQLContext,
    info: GraphQLResolveInfo,
  ) => unknown;
}

export type OperationKind = 'query' | 'mutation' | 'subscription' | 'field';

/** What @Query, @Mutation, @Subscription and @ResolveField record. */
export interface OperationDef {
  key: string;
  kind: OperationKind;
  /** The field's name; undefined: the method name. */
  name: string | undefined;
  type: TypeInput | undefined;
  options: SubscriptionOptions;
  /** The metadata object of the class that declared it (a subclass's replaces its parent's). */
  owner: object;
}

export interface ArgsOptions extends BaseTypeOptions {
  /** One argument by name, as `@Args('name', ...)` gives it. */
  name?: string;
  /** The argument's type, when not given as the second argument. */
  type?: TypeInput;
  defaultValue?: unknown;
  deprecationReason?: string;
  /**
   * Validates (and transforms) the value before the method runs, like a route's body schema:
   * any Standard Schema (zod, valibot, arktype...). Failures answer BAD_USER_INPUT.
   */
  schema?: StandardSchemaV1;
}

/** What @Args, @Parent, @Context and @Info record, one per method parameter. */
export type ParamDef =
  | {
      kind: 'args';
      /** One argument by name; undefined: every argument, as an object. */
      name: string | undefined;
      /** An @ArgsType class (its fields become the arguments), or the named argument's type. */
      type: TypeInput | undefined;
      options: ArgsOptions;
    }
  | { kind: 'parent' }
  | { kind: 'context'; key: string | undefined }
  | { kind: 'info' };

export interface ResolverDef {
  /** The object type whose fields @ResolveField methods resolve (class, or name in schema-first). */
  of: TypeInput | string | undefined;
}

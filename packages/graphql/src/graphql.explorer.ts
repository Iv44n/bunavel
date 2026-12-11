import { inject, ModuleRef } from '@bunavel/core';
import { type Binding, isScoped, runInCall, type Class } from '@bunavel/core/internal';
import {
  getEnhancers,
  HttpException,
  ServiceUnavailableException,
  type EnhancerDef,
  type RouteInfo,
} from '@bunavel/http';
import { cancelsOnDisconnect, GlobalEnhancers } from '@bunavel/http/internal';
import type { GraphQLFieldResolver } from 'graphql';
import { getParams } from './decorators/param.decorators';
import { decoratorName, getOperations, getResolverDef } from './decorators/resolver.decorators';
import { getTypeDef } from './decorators/type.decorators';
import { bindFilters, bindGuards, bindInterceptors } from './execution/bind-enhancers';
import { callMethod } from './execution/call-method';
import { compileResolver } from './execution/compile-resolver';
import { GqlExecutionContext } from './execution/gql-execution-context';
import { subscriptionConfig } from './execution/subscription-fields';
import { GRAPHQL_OPTIONS } from './graphql.constants';
import type { GraphQLContext } from './interfaces/graphql-context.interface';
import type { OperationDef, OperationKind } from './interfaces/resolver-options.interface';
import type { ResolvedField } from './schema/type-factory';
import { isThunk } from './utils/type-input.util';

export type RootKind = Exclude<OperationKind, 'field'>;

export interface ExploredResolvers {
  root: Record<RootKind, ResolvedField[]>;
  /** @ResolveField methods, by what their @Resolver() names: a class or a type name. */
  fields: Map<Function | string, ResolvedField[]>;
  /** Some resolver or enhancer is request-scoped: each request needs a RequestScope. */
  scoped: boolean;
  /** The guards, interceptors and filters built for resolvers (singletons, not stand-ins). */
  enhancers: Set<object>;
}

const ROOT_TYPE: Record<RootKind, string> = {
  query: 'Query',
  mutation: 'Mutation',
  subscription: 'Subscription',
};

/** The GraphQL type name a resolver's `of` stands for. */
export function typeNameOf(of: Function | string): string {
  return typeof of === 'string' ? of : (getTypeDef(of)?.name ?? of.name);
}

/**
 * Finds @Resolver providers in every module and compiles each resolver method with its
 * guards, interceptors, filters and parameters into a graphql-js resolver.
 */
export class GraphQLExplorer {
  private readonly moduleRef = inject(ModuleRef);
  private readonly options = inject(GRAPHQL_OPTIONS);
  private readonly globals = inject(GlobalEnhancers);

  explore(): ExploredResolvers {
    const out: ExploredResolvers = {
      root: { query: [], mutation: [], subscription: [] },
      fields: new Map(),
      scoped: false,
      enhancers: new Set(),
    };
    const seen = new Set<Function>();

    for (const mod of this.moduleRef.container.modules) {
      for (const record of mod.records.values()) {
        const cls = record.token;

        if (typeof cls !== 'function' || seen.has(cls) || !getResolverDef(cls)) continue;

        seen.add(cls);
        const binding = mod.binding(cls as Class<Record<string, unknown>>);

        if (binding.scoped) out.scoped = true;

        this.compileClass(mod, cls, binding, out);
      }
    }

    return out;
  }

  private compileClass(
    mod: ModuleRef,
    cls: Function,
    binding: Binding<Record<string, unknown>>,
    out: ExploredResolvers,
  ): void {
    const rawOf = getResolverDef(cls)!.of;
    const of = rawOf === undefined ? undefined : isThunk(rawOf) ? rawOf() : rawOf;

    if (of !== undefined && typeof of !== 'string' && typeof of !== 'function')
      throw new Error(`@Resolver() on ${cls.name}: expected a class or a type name`);

    const enhancers = getEnhancers(cls as Class);
    const pick = (defs: EnhancerDef[], kind: EnhancerDef['kind']) =>
      defs.filter((d) => d.kind === kind).flatMap((d) => d.items);
    const classDefs = enhancers.filter((e) => e.key === undefined);

    for (const def of getOperations(cls)) {
      const where = `${cls.name}.${def.key}`;
      const name = def.name ?? def.key;

      if (def.kind === 'field' && of === undefined)
        throw new Error(
          `${where}: @ResolveField() needs the type on the class: @Resolver(() => Type)`,
        );

      const parentType =
        def.kind === 'field' ? typeNameOf(of as Function | string) : ROOT_TYPE[def.kind];
      const methodDefs = enhancers.filter((e) => e.key === def.key);
      const withGlobals = def.kind !== 'field' || this.options.fieldResolverEnhancers === true;
      const guards = bindGuards(mod, [
        ...(withGlobals ? this.globals.guards : []),
        ...pick(classDefs, 'guard'),
        ...pick(methodDefs, 'guard'),
      ]);
      const interceptors = bindInterceptors(mod, [
        ...(withGlobals ? this.globals.interceptors : []),
        ...pick(classDefs, 'interceptor'),
        ...pick(methodDefs, 'interceptor'),
      ]);
      const filters = bindFilters(mod, [
        ...pick(methodDefs, 'filter'),
        ...pick(classDefs, 'filter'),
        ...(withGlobals ? this.globals.filters : []),
      ]);

      for (const e of [...guards, ...interceptors, ...filters]) {
        if (isScoped(e)) out.scoped = true;
        else out.enhancers.add(e);
      }

      const route: RouteInfo = {
        controller: cls,
        handler: def.key,
        method: def.kind === 'field' ? 'FIELD' : def.kind.toUpperCase(),
        path: `${parentType}.${name}`,
        app: mod.container,
        metadata: new Map([
          ...pick(classDefs, 'metadata'),
          ...pick(methodDefs, 'metadata'),
        ] as Array<[unknown, unknown]>),
      };
      const params = getParams(cls, def.key);
      const step = compileResolver({
        call: callMethod(cls, def.key, binding, params),
        guards,
        interceptors,
        filters,
        // An HttpException left by work an abort left running: an answer nobody waits for.
        onLate: (error, ctx) => {
          if (!(error instanceof HttpException)) this.globals.onUnhandled(error, ctx.http);
        },
        cancelOnDisconnect: cancelsOnDisconnect(route.metadata, this.globals.cancelOnDisconnect),
      });

      // Each call runs as the current call: services it reaches see its signal.
      // A checkpoint on every call: graphql 16 keeps resolving after the client left (17
      // stops itself), and a later mutation field must not run. A boolean read until then.
      const run: GraphQLFieldResolver<unknown, unknown> = (parent, args, context, info) => {
        const ctx = new GqlExecutionContext(args, parent, context as GraphQLContext, info, route);

        if (ctx.aborted) throw new ServiceUnavailableException('The operation was aborted');

        return runInCall(ctx, step);
      };

      const field: ResolvedField = {
        name,
        type: def.type,
        options: def.options,
        params,
        config:
          def.kind === 'subscription'
            ? subscriptionConfig(
                name,
                where,
                (parent, args, context, info) => {
                  const call = new GqlExecutionContext(
                    args,
                    parent,
                    context as GraphQLContext,
                    info,
                    route,
                  );

                  return { call, out: runInCall(call, step) };
                },
                def.options,
              )
            : { resolve: run },
        where: `${where} (@${decoratorName(def.kind)})`,
      };

      if (def.kind === 'field') this.addField(out, of as Function | string, field);
      else this.addRoot(out, def, field);
    }
  }

  private addRoot(out: ExploredResolvers, def: OperationDef, field: ResolvedField): void {
    const list = out.root[def.kind as RootKind];
    const clash = list.find((f) => f.name === field.name);

    if (clash)
      throw new Error(
        `${ROOT_TYPE[def.kind as RootKind]}.${field.name} is resolved twice: ${clash.where} and ${field.where}`,
      );

    list.push(field);
  }

  private addField(out: ExploredResolvers, of: Function | string, field: ResolvedField): void {
    let list = out.fields.get(of);

    if (!list) out.fields.set(of, (list = []));

    const clash = list.find((f) => f.name === field.name);

    if (clash)
      throw new Error(
        `${typeNameOf(of)}.${field.name} is resolved twice: ${clash.where} and ${field.where}`,
      );

    list.push(field);
  }
}

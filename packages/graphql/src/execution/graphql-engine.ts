import { currentObservedCall, observe } from '@bunavel/core/internal';
import { RequestScope } from '@bunavel/core';
import { parseSize, type Context } from '@bunavel/http';
import type { GlobalEnhancers, HeldScopes } from '@bunavel/http/internal';
import type {
  ExecutionArgs,
  ExecutionResult,
  FormattedExecutionResult,
  GraphQLSchema,
  OperationDefinitionNode,
  ValidationRule,
} from 'graphql';
import { execute, getOperationAST, GraphQLError, subscribe } from '../utils/peers';
import type { GraphQLModuleOptions } from '../interfaces/graphql-module-options.interface';
import type { GraphQLContext } from '../interfaces/graphql-context.interface';
import { createContext } from './create-context';
import { DocumentCache } from './document-cache';
import { formatError } from './format-error';

/** A GraphQL request, however it arrived (POST body, GET query, graphql-ws Subscribe). */
export interface GraphQLParams {
  query: string;
  variables?: Record<string, unknown> | null;
  operationName?: string | null;
}

/** What a request turned out to be, before execution. */
export type Planned =
  | { ok: false; errors: readonly GraphQLError[] }
  | {
      ok: true;
      operation: OperationDefinitionNode;
      /** Builds the context and runs the operation. */
      run: (http: Context, options?: RunOptions) => Promise<Outcome>;
      /** The arguments to execute it with yourself (graphql-ws executes on its own). */
      args: (context: GraphQLContext, signal: AbortSignal) => ExecutionArgs;
    };

export interface RunOptions {
  /** A WebSocket subscription's ConnectionInit payload. */
  connectionParams?: Readonly<Record<string, unknown>>;
  /** Cancels execution (default: the request's signal). */
  signal?: AbortSignal;
}

export type Outcome =
  | { kind: 'result'; result: ExecutionResult; context: GraphQLContext }
  | { kind: 'stream'; stream: AsyncIterable<ExecutionResult>; context: GraphQLContext };

/** Executes requests against the built schema, for the HTTP, SSE and WebSocket transports. */
export class GraphQLEngine {
  readonly documents: DocumentCache;
  /** Largest POST body and WebSocket message, in bytes. */
  readonly maxBodySize: number;

  constructor(
    readonly schema: GraphQLSchema,
    readonly options: GraphQLModuleOptions,
    private readonly globals: GlobalEnhancers,
    /** Some resolver or enhancer is request-scoped. */
    readonly scoped: boolean,
    /** Validation rules besides the specified ones (limits, no introspection, the app's). */
    rules: readonly ValidationRule[],
  ) {
    this.documents = new DocumentCache(schema, rules, {
      size: options.documentCacheSize ?? 1000,
      maxTokens: options.maxTokens ?? 10_000,
    });
    this.maxBodySize = parseSize(options.maxBodySize ?? '1mb', 'GraphQLModule maxBodySize');
  }

  /** A context for an operation, with what the module's `context` option adds. */
  context(
    http: Context,
    connectionParams?: Readonly<Record<string, unknown>>,
  ): Promise<GraphQLContext> {
    return createContext(http, connectionParams, this.options.context);
  }

  /** Parses, validates and picks the operation; request errors come back without running anything. */
  plan(params: GraphQLParams): Planned {
    const prepared = this.documents.prepare(params.query);

    if (!prepared.ok) return prepared;

    const operation = getOperationAST(prepared.document, params.operationName);

    if (!operation) {
      const message = params.operationName
        ? `Unknown operation named '${params.operationName}'`
        : 'Must provide operation name if query contains multiple operations';

      return { ok: false, errors: [new GraphQLError(message)] };
    }

    const document = prepared.document;

    // graphql 17 takes the signal (resolvers read it as info.getAbortSignal()); 16 ignores it.
    const args = (context: GraphQLContext, signal: AbortSignal): ExecutionArgs => {
      const execArgs: ExecutionArgs & { abortSignal?: AbortSignal } = {
        schema: this.schema,
        document,
        contextValue: context,
        variableValues: params.variables ?? undefined,
        operationName: params.operationName ?? undefined,
        abortSignal: signal,
      };

      return execArgs;
    };

    return {
      ok: true,
      operation,
      args,
      // Observed (a span) inside an observed request: `query GetUser`, failed on errors.
      run: (http, runOptions = {}) =>
        observe(
          currentObservedCall()?.instrumentation,
          () => ({
            kind: 'internal',
            op: 'graphql',
            name: operation.name
              ? `${operation.operation} ${operation.name.value}`
              : operation.operation,
            attributes: {
              'graphql.operation.type': operation.operation,
              'graphql.operation.name': operation.name?.value,
            },
          }),
          async (): Promise<Outcome> => {
            const context = await this.context(http, runOptions.connectionParams);
            const signal = runOptions.signal ?? http.req.signal;
            const execArgs = args(context, signal);

            if (operation.operation === 'subscription') {
              const out = await subscribe(execArgs);

              if (Symbol.asyncIterator in out) return { kind: 'stream', stream: out, context };

              return { kind: 'result', result: out, context };
            }

            const result = await execute(execArgs);

            // graphql 17 rejects once the signal aborts; 16 ignores it and runs to the end
            // (resolvers stop at bunavel's checkpoints). Either way nobody reads the result.
            signal.throwIfAborted();

            return { kind: 'result', result, context };
          },
          (out) => ({ failed: out.kind === 'result' && (out.result.errors?.length ?? 0) > 0 }),
        ),
    };
  }

  /** The result as sent: errors mapped (HttpException → extensions.code) and masked. */
  format(result: ExecutionResult, http: Context): FormattedExecutionResult {
    const out: FormattedExecutionResult = {};

    if (result.errors?.length) {
      const options = {
        mask: this.options.maskErrors !== false,
        mappers: this.globals.mappers(),
        http,
        report: (error: unknown) => this.globals.onUnhandled(error, http),
      };
      const custom = this.options.formatError;

      (out as { errors: unknown }).errors = result.errors.map((e) =>
        custom ? custom(formatError(e, options), e) : formatError(e, options),
      );
    }

    if (result.data !== undefined) (out as { data: unknown }).data = result.data;

    if (result.extensions !== undefined)
      (out as { extensions: unknown }).extensions = result.extensions;

    return out;
  }

  /** An error raised outside execution (the `context` option, a stream) as a GraphQL error. */
  toGraphQLError(error: unknown): GraphQLError {
    if (error instanceof GraphQLError) return error;

    const message = error instanceof Error ? error.message : String(error);

    return new GraphQLError(message, {
      originalError: error instanceof Error ? error : new Error(message),
    });
  }

  /** Reports an error outside any result (a stream that failed), through onUnhandledError. */
  reportError(error: unknown, http: Context): void {
    this.globals.onUnhandled(error, http);
  }

  /** The app's request scopes waiting for work an abort left running. */
  get held(): HeldScopes {
    return this.globals.held;
  }

  /** Gives `http` a RequestScope when something request-scoped may be resolved. */
  enterScope(http: Context): RequestScope | undefined {
    if (!this.scoped || http._scope) return undefined;

    return (http._scope = new RequestScope(http));
  }
}

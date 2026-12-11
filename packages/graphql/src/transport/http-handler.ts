import { HttpException, type Context } from '@bunavel/http';
import type { GraphQLError } from 'graphql';
import type { GraphQLEngine, GraphQLParams, Outcome } from '../execution/graphql-engine';
import { graphiqlPage } from '../utils/graphiql';
import { readJsonBody } from './read-body';
import { sseResponse } from './sse-response';

const GRAPHQL_RESPONSE = 'application/graphql-response+json';
const JSON_TYPE = 'application/json';

/** Options the handler reads once, at boot. */
export interface HttpHandlerOptions {
  path: string;
  graphiql: { title: string } | undefined;
  subscriptions: boolean;
  sse: boolean;
}

const jsonResponse = (
  body: unknown,
  status: number,
  type: string,
  headers?: Record<string, string>,
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': `${type}; charset=utf-8`, ...headers },
  });

/** A request-level error (nothing executed): `{ errors }` only. */
const requestError = (
  message: string,
  status: number,
  type: string,
  headers?: Record<string, string>,
) => jsonResponse({ errors: [{ message }] }, status, type, headers);

function parseJsonParam(value: string | null, name: string): Record<string, unknown> | undefined {
  if (value === null || value === '') return undefined;

  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    throw new HttpException(400, `${name} must be a JSON object`);
  }

  if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed)))
    throw new HttpException(400, `${name} must be a JSON object`);

  return (parsed ?? undefined) as Record<string, unknown> | undefined;
}

/** The request's GraphQL params, from the query string (GET) or a JSON body (POST). */
async function readParams(http: Context, limit: number): Promise<GraphQLParams> {
  const req = http.req;
  let raw: Record<string, unknown>;

  if (req.method === 'GET') {
    const search = new URL(req.url).searchParams;

    raw = {
      query: search.get('query'),
      variables: parseJsonParam(search.get('variables'), 'variables'),
      operationName: search.get('operationName'),
    };
  } else {
    const type = req.headers.get('content-type') ?? '';

    if (!/^application\/(graphql-response\+)?json\b/i.test(type.trim()))
      throw new HttpException(415, 'POST requests must have Content-Type: application/json');

    const body = await readJsonBody(http, limit);

    if (typeof body !== 'object' || body === null || Array.isArray(body))
      throw new HttpException(
        400,
        'The body must be a JSON object { query, variables?, operationName? }',
      );

    raw = body as Record<string, unknown>;
  }

  const { query, variables, operationName } = raw;

  if (typeof query !== 'string' || query === '') throw new HttpException(400, 'Missing query');

  if (variables != null && (typeof variables !== 'object' || Array.isArray(variables)))
    throw new HttpException(400, 'variables must be an object');

  if (operationName != null && typeof operationName !== 'string')
    throw new HttpException(400, 'operationName must be a string');

  return {
    query,
    variables: variables as Record<string, unknown> | null | undefined,
    operationName: operationName as string | null | undefined,
  };
}

/**
 * GraphQL over HTTP: POST with a JSON body, or GET (queries only) with `query`, `variables`
 * and `operationName` in the query string. Answers `application/graphql-response+json` when
 * the client accepts it (request errors are then 4xx), else `application/json` (always 200
 * once the request is well formed). `Accept: text/event-stream` gets Server-Sent Events,
 * which is how subscriptions run over HTTP. A browser GET without a query gets GraphiQL.
 */
export async function handleHttp(
  engine: GraphQLEngine,
  http: Context,
  options: HttpHandlerOptions,
): Promise<Response> {
  const req = http.req;
  const accept = req.headers.get('accept') ?? '';

  if (req.method !== 'GET' && req.method !== 'POST') {
    if (req.method === 'OPTIONS')
      return new Response(null, { status: 204, headers: { allow: 'GET, POST' } });

    return requestError('GraphQL requests use GET or POST', 405, JSON_TYPE, { allow: 'GET, POST' });
  }

  if (
    options.graphiql &&
    req.method === 'GET' &&
    accept.includes('text/html') &&
    !new URL(req.url).searchParams.has('query')
  ) {
    const page = graphiqlPage(options.path, options.graphiql.title, options.subscriptions);

    return new Response(page.html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': page.csp,
        'x-content-type-options': 'nosniff',
      },
    });
  }

  const modern = accept.includes(GRAPHQL_RESPONSE);
  const type = modern ? GRAPHQL_RESPONSE : JSON_TYPE;
  const wantsStream = options.sse && accept.includes('text/event-stream');

  let params: GraphQLParams;

  try {
    params = await readParams(http, engine.maxBodySize);
  } catch (error) {
    if (error instanceof HttpException) return requestError(error.message, error.status, type);

    throw error;
  }

  const planned = engine.plan(params);
  const failed = (errors: readonly GraphQLError[]) =>
    jsonResponse(engine.format({ errors }, http), modern ? 400 : 200, type);

  if (!planned.ok) return failed(planned.errors);

  const kind = planned.operation.operation;

  if (req.method === 'GET' && kind !== 'query')
    return requestError(
      `${kind === 'mutation' ? 'Mutations' : 'Subscriptions'} use POST`,
      405,
      type,
      { allow: 'POST' },
    );

  if (kind === 'subscription' && !wantsStream) {
    return requestError(
      `Subscriptions run over WebSocket (graphql-transport-ws)${options.sse ? ' or with Accept: text/event-stream' : ''}`,
      400,
      type,
    );
  }

  const own = engine.enterScope(http);
  // A scope middleware opened ends once the response is returned; a stream outlives that.
  const inherited = !own && wantsStream ? http._scope : undefined;
  let handedOff = false;

  try {
    let outcome: Outcome;

    try {
      outcome = await planned.run(http);
    } catch (error) {
      // The client went away mid-operation (execution was aborted): nobody reads a reply.
      if (req.signal.aborted) return new Response(null, { status: 499 });

      // The `context` option threw: a request error, mapped and masked like any other.
      const body = engine.format({ errors: [engine.toGraphQLError(error)] }, http);
      const status = body.errors?.[0]?.extensions?.status;

      return jsonResponse(body, typeof status === 'number' ? status : 500, type);
    }

    if (wantsStream) {
      handedOff = true;

      if (inherited) inherited.detached = true;

      const scope = own ?? inherited;

      // Ends once the stream does and work an aborted resolver left running settled.
      return sseResponse(engine, http, outcome, () => {
        if (scope) engine.held.endWhenSettled(http, () => void scope.end());
        else engine.held.track(http);
      });
    }

    if (outcome.kind === 'stream') throw new Error('unreachable: a stream without event-stream');

    const result = outcome.result;
    // Variables that don't fit, a missing operation: a request error, nothing executed.
    const status = result.data === undefined && result.errors?.length && modern ? 400 : 200;

    return jsonResponse(engine.format(result, http), status, type);
  } finally {
    // Work an aborted resolver left running still uses the scope: it ends once that settles.
    if (!handedOff && own) engine.held.endWhenSettled(http, () => void own.end());
    // No scope of its own (and none from scoped middleware, whose own end tracks it): close()
    // still waits for that work.
    else if (!handedOff && !http._scope) engine.held.track(http);
  }
}

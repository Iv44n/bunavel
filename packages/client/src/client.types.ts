import type { StandardSchemaV1 } from '@bunavel/core';
import type { RouteSchemas } from '@bunavel/http';
import type { SafeFailure, SafeResult } from './interfaces';

/** What `new Headers()` takes (a record, pairs or Headers), in any environment's typings. */
export type HeadersInput = ConstructorParameters<typeof Headers>[0];

/** What a request body can be. */
export type BodyInput = NonNullable<ConstructorParameters<typeof Request>[1]>['body'];

/** Methods the client calls. */
export type ClientMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A path or query value: they travel as strings, so a coercing schema takes any of these. */
export type Scalar = string | number | boolean;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** Keys JSON keeps; a key whose value may be undefined may be missing. */
type JsonObject<T> = Simplify<
  {
    [K in keyof T as T[K] extends Function ? never : undefined extends T[K] ? never : K]: Jsonify<
      T[K]
    >;
  } & {
    [K in keyof T as T[K] extends Function ? never : undefined extends T[K] ? K : never]?: Jsonify<
      Exclude<T[K], undefined>
    >;
  }
>;

/**
 * What `JSON.stringify` makes of a value: Dates become strings, functions go, a key holding
 * undefined goes (so it is optional), and undefined in an array becomes null.
 */
export type Jsonify<T> = T extends Date
  ? string
  : T extends { toJSON(): infer J }
    ? Jsonify<J>
    : T extends string | number | boolean | null
      ? T
      : T extends undefined | Function | symbol | bigint
        ? never
        : T extends readonly (infer E)[]
          ? (undefined extends E ? Jsonify<Exclude<E, undefined>> | null : Jsonify<E>)[]
          : T extends object
            ? JsonObject<T>
            : unknown;

/** The schemas a handler's `Ctx<P, S>` names, read from its type-only '~schemas'. */
type SchemasOf<F> = F extends (ctx: infer X, ...rest: never[]) => unknown
  ? unknown extends X
    ? {} // no ctx parameter
    : [X] extends [{ readonly '~schemas'?: infer S }]
      ? [NonNullable<S>] extends [infer N extends RouteSchemas]
        ? N
        : {}
      : {}
  : {};

type Out<S> = S extends StandardSchemaV1 ? StandardSchemaV1.InferOutput<S> : never;
type SuccessKey = 200 | 201 | 202 | 203 | 206 | 207 | 208 | 226;

/** A response map's keys as numbers: `{ '404': X }` and `{ 404: X }` alike. */
type StatusKeys<R> = {
  [K in keyof R]: K extends number ? K : K extends `${infer N extends number}` ? N : never;
}[keyof R];

/** The map's entry for status N, under a numeric or a quoted key. */
type EntryAt<R, N extends number> = N extends keyof R
  ? R[N]
  : `${N}` extends keyof R
    ? R[`${N}`]
    : never;

/** What a response schema sends: its output, or the outputs of its 2xx entries. */
type ResponseOutput<R> = R extends StandardSchemaV1
  ? Out<R>
  : { [N in StatusKeys<R> & SuccessKey]: Out<EntryAt<R, N>> }[StatusKeys<R> & SuccessKey];

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
type ToNumber<S> = S extends `${infer N extends number}` ? N : never;

/** The statuses of a non-2xx answer: 300 to 599. */
export type ErrorStatus = ToNumber<`${3 | 4 | 5}${Digit}${Digit}`>;

/** The error bodies a response schema map declares, by status: `{ 404: NotFound }`. */
type ErrorsOf<F> =
  SchemasOf<F> extends { response: infer R }
    ? R extends StandardSchemaV1
      ? {}
      : { [N in StatusKeys<R> & ErrorStatus]: Jsonify<Out<EntryAt<R, N>>> }
    : {};

/** Raw answers: their body has no type to give. */
type Raw = Response | ReadableStream | Blob | ArrayBuffer | ArrayBufferView;

/** undefined when A may be null or undefined: those are sent as an empty answer. */
type Empty<A> = [Extract<A, null | undefined | void>] extends [never] ? never : undefined;

/** The body of a 2xx answer as JSON; a raw Response or stream gives unknown. */
type Answer<A> = [A] extends [never]
  ? unknown
  : [Extract<A, Raw>] extends [never]
    ? Jsonify<Exclude<A, null | undefined | void>> | Empty<A>
    : unknown;

type Returned<F> = F extends (...args: never[]) => infer R ? Awaited<R> : unknown;

/** The response schema's output when the Ctx names one, else what the handler returns. */
type OutputOf<F> =
  SchemasOf<F> extends { response: infer R }
    ? [ResponseOutput<R>] extends [never]
      ? Answer<Returned<F>> // a map of error statuses only: the success goes as returned
      : Answer<ResponseOutput<R>> | Empty<Returned<F>>
    : Answer<Returned<F>>;

/**
 * One route, as the map `bunavel routes` writes names it: the controller and the handler's
 * method name. `Multipart` is set for routes that declare `files`: their body is a FormData. A
 * method TypeScript can't see (a private one) gives an untyped route.
 */
export interface Route<C, M extends string, Multipart extends boolean = false> {
  schemas: M extends keyof C ? SchemasOf<C[M]> : {};
  output: M extends keyof C ? OutputOf<C[M]> : unknown;
  /** Error bodies by status, from a response schema map the handler's Ctx names. */
  errors: M extends keyof C ? ErrorsOf<C[M]> : {};
  multipart: Multipart;
}

/** Any map of `'METHOD /path'` to a Route. */
export type RouteMap = Record<
  string,
  { schemas: unknown; output: unknown; multipart: boolean; errors?: unknown }
>;

/**
 * A route's failures: one per declared error status, typed by its schema, then every other
 * status with an ErrorBody. With none declared, a plain SafeFailure.
 */
export type FailureOf<E> = [keyof E & number] extends [never]
  ? SafeFailure
  : | { [K in keyof E & number]: SafeFailure<K, E[K]> }[keyof E & number]
    | SafeFailure<Exclude<ErrorStatus, keyof E>>;

type ErrorsAt<X> = X extends { errors: infer E } ? E : {};

type In<S, Fallback> = S extends StandardSchemaV1 ? StandardSchemaV1.InferInput<S> : Fallback;
type Wire<T> = { [K in keyof T]: unknown extends T[K] ? Scalar : T[K] };

type LastColon<K extends string> = K extends `${string}:${infer R}` ? LastColon<R> : K;
type Segments<P extends string> = P extends `${infer A}/${infer B}` ? A | Segments<B> : P;
/** As Bun: ':a-:b' is one param named after its last ':', '*name' a rest ('*' alone is '*'). */
type SegmentKey<S extends string> = S extends `:${infer R}`
  ? LastColon<R>
  : S extends `*${infer N}`
    ? N extends ''
      ? '*'
      : N
    : never;
type ParamKeys<P extends string> = SegmentKey<Segments<P>>;

/**
 * Params from the path when the route has no params schema: '/users/:id' → { id }. A segment
 * ':from-:to' is one param, `to`, holding the whole segment.
 */
export type PathParams<P extends string> = { [K in ParamKeys<P>]: Scalar };

/** A required option when T has a required key, else an optional one. */
type Field<K extends string, T> = {} extends T ? { [_ in K]?: T } : { [_ in K]: T };

type Params<Path extends string, S> = S extends { params: StandardSchemaV1 }
  ? Wire<In<S['params'], {}>>
  : PathParams<Path>;
type Query<S> = S extends { query: StandardSchemaV1 }
  ? Wire<In<S['query'], {}>>
  : Record<string, Scalar | readonly Scalar[] | undefined>;
type Body<S, Multipart> = Multipart extends true
  ? FormData
  : S extends { body: StandardSchemaV1 }
    ? In<S['body'], unknown>
    : unknown;

/** Every call also takes an abort signal. */
export interface RequestExtras {
  signal?: AbortSignal;
}

/** Header values by name; undefined ones aren't sent. */
export type HeadersRecord = Record<string, Scalar | undefined>;

/**
 * A call's headers. When the handler's Ctx names a headers schema, a record's names it lists
 * are checked against it (all optional: headers set on the client count too); header names are
 * lowercase there, as the schema's are. A Headers object goes unchecked.
 */
type CallHeaders<S> = S extends { headers: StandardSchemaV1 }
  ? (Partial<Wire<In<S['headers'], {}>>> & HeadersRecord) | Headers
  : HeadersInput | HeadersRecord;

/**
 * The options of a call to one route: what is required follows its schemas and path. A GET
 * sends no body.
 */
export type RequestOptions<
  Path extends string,
  R extends RouteMap[string],
  M extends ClientMethod = ClientMethod,
> = Simplify<
  Field<'params', Params<Path, R['schemas']>> &
    Field<'query', Query<R['schemas']>> &
    (M extends 'GET' ? {} : Field<'body', Body<R['schemas'], R['multipart']>>) & {
      headers?: CallHeaders<R['schemas']>;
    } & RequestExtras
>;

type Args<Path extends string, R extends RouteMap[string], M extends ClientMethod> =
  {} extends RequestOptions<Path, R, M>
    ? [options?: RequestOptions<Path, R, M>]
    : [options: RequestOptions<Path, R, M>];

/** The paths a map has for a method. */
export type PathsOf<R, M extends ClientMethod> = {
  [K in keyof R]: K extends `${M} ${infer P}` ? P : never;
}[keyof R];

type At<R extends RouteMap, M extends ClientMethod, P extends string> = R[`${M} ${P}` & keyof R];

type Call<R extends RouteMap, M extends ClientMethod> = <P extends PathsOf<R, M> & string>(
  path: P,
  ...args: Args<P, At<R, M, P>, M>
) => Promise<At<R, M, P>['output']>;

type SafeCall<R extends RouteMap, M extends ClientMethod> = <P extends PathsOf<R, M> & string>(
  path: P,
  ...args: Args<P, At<R, M, P>, M>
) => Promise<SafeResult<At<R, M, P>['output'], FailureOf<ErrorsAt<At<R, M, P>>>>>;

/** The same calls, resolving with a SafeResult instead of rejecting on a non-2xx answer. */
export interface SafeClient<R extends RouteMap> {
  get: SafeCall<R, 'GET'>;
  post: SafeCall<R, 'POST'>;
  put: SafeCall<R, 'PUT'>;
  patch: SafeCall<R, 'PATCH'>;
  delete: SafeCall<R, 'DELETE'>;
}

/** The client `createClient()` returns: one function per method, keyed by the route's path. */
export interface Client<R extends RouteMap> {
  get: Call<R, 'GET'>;
  post: Call<R, 'POST'>;
  put: Call<R, 'PUT'>;
  patch: Call<R, 'PATCH'>;
  delete: Call<R, 'DELETE'>;
  /** Calls that resolve with `{ ok, data }` or `{ ok: false, status, error }` instead of throwing. */
  safe: SafeClient<R>;
}

import type { ModuleRef } from '@bunavel/core';
import { currentModuleRef, readMeta } from '@bunavel/core/internal';
import { Context } from '@bunavel/http';
import type { Duration } from './duration';
import { toHttpException } from './errors';
import {
  resolveBreaker,
  resolveBulkhead,
  resolveRetry,
  resolveTimeout,
  type BulkheadOptions,
  type CircuitBreakerOptions,
  type PolicyOptions,
  type RetryOptions,
} from './options';
import { hasStages, invoke, runStages, type AttemptContext, type Stages } from './policy';
import { ResilienceService, shouldFallBack } from './service';

// Other packages' metadata, read through their global symbols (no import needed).
const ROUTES = Symbol.for('bunavel:routes');
const GATEWAY = Symbol.for('bunavel:gateway');
const MESSAGES = Symbol.for('bunavel:messages');
const PROCESSOR = Symbol.for('bunavel:queue:processor');
const PROCESS = Symbol.for('bunavel:queue:process');
const CLASS_LAYER = Symbol.for('bunavel:resilience:class');

type FallbackFn = (this: unknown, error: unknown, ...args: never[]) => unknown;

export interface FallbackOptions {
  /** Which errors the fallback answers. Default: all but client errors (4xx other than 408/429). */
  handleIf?: (error: unknown) => boolean;
}

/** What the decorators on one method (or one class) ask for. */
interface Layer {
  retry?: RetryOptions | false;
  /** null: a bare @Timeout(), resolved from the preset, then `defaults.timeout`, then 5 s. */
  timeout?: Duration | false | null;
  circuitBreaker?: CircuitBreakerOptions | false;
  bulkhead?: BulkheadOptions | false;
  preset?: string;
  fallback?: { target: string | symbol | FallbackFn; handleIf: FallbackOptions['handleIf'] };
}
type LayerKey = keyof Layer;

const LABEL: Record<LayerKey, string> = {
  retry: '@Retry',
  timeout: '@Timeout',
  circuitBreaker: '@CircuitBreaker',
  bulkhead: '@Bulkhead',
  preset: '@Resilience',
  fallback: '@Fallback',
};

type Kind = 'http' | 'ws' | 'queue' | 'method';

interface ResolvedSite {
  kind: Kind;
  source: string;
  withRetry: Stages;
  withoutRetry: Stages;
  /** The retry came from a decorator (method or class), not a preset. */
  retryFromDecorator: boolean;
  idempotent: boolean;
  fallback:
    | { target: string | symbol | FallbackFn; handleIf: FallbackOptions['handleIf'] }
    | undefined;
  /** Nothing to do: call the method as is. */
  empty: boolean;
  /** The class chain has a class-level layer (calls are tracked to spot nested super calls). */
  layered: boolean;
  /** Without the class layer: for a call from an override of the same method (built lazily). */
  nested?: ResolvedSite;
}

/** One decorated method: the original function and what its own decorators ask for. */
interface Site {
  key: string | symbol;
  original: (...args: unknown[]) => unknown;
  layer: Layer;
  /** Resolved per service (app) and per concrete class. */
  cache: WeakMap<ResilienceService, Map<Function, ResolvedSite>>;
  wrapper?: Function;
  /** The class whose prototype holds the wrapper (found on first use). */
  declaring?: Function;
  /** Already warned that a handler read the raw body, so it can't be retried. */
  warnedBody?: boolean;
}

const sites = new WeakMap<Function, Site>();
/** Instances built inside DI, and the module that built them (from the method decorators' initializers). */
const instanceRefs = new WeakMap<object, ModuleRef>();
const refServices = new WeakMap<ModuleRef, ResilienceService | null>();
/** Instances and classes seen by an app's ResilienceExplorer. */
const owners = new WeakMap<object, ResilienceService>();
let standalone: ResilienceService | undefined;

/** @internal The app's service for this instance; a shared default outside DI. */
export function serviceFor(self: object): ResilienceService {
  const ref = instanceRefs.get(self);
  if (ref) {
    let svc = refServices.get(ref);
    if (svc === undefined) {
      svc = ref.get(ResilienceService, { optional: true }) ?? null;
      refServices.set(ref, svc);
    }
    if (svc) return svc;
  }
  return (
    owners.get(self) ?? owners.get(self.constructor) ?? (standalone ??= new ResilienceService({}))
  );
}

/** @internal Called by the explorer for every instance and class of an app. */
export function claim(target: object, svc: ResilienceService): void {
  owners.set(target, svc);
}

// ------------------------------------------------------------------ decorators

type AsyncMethod<This, A extends unknown[], R> = (this: This, ...args: A) => PromiseLike<R>;

/**
 * Works on a method that returns a promise (a sync method is a compile error: the wrapper is
 * async), or on a class: then it applies to its route, `@SubscribeMessage` and `@Process`
 * handlers.
 */
export interface ResilienceDecorator {
  <This, A extends unknown[], R>(
    value: AsyncMethod<This, A, R>,
    ctx: ClassMethodDecoratorContext<This, AsyncMethod<This, A, R>>,
  ): void;
  (value: abstract new (...args: never[]) => unknown, ctx: ClassDecoratorContext): void;
}

function decorator<K extends LayerKey>(key: K, value: Layer[K]): ResilienceDecorator {
  return ((target: Function, ctx: DecoratorContext) => {
    if (ctx.kind === 'class') return onClass(target, ctx, key, value);
    if (ctx.kind !== 'method')
      throw new TypeError(`${LABEL[key]} applies to methods and classes, not to a ${ctx.kind}`);
    return onMethod(target, ctx, key, value);
  }) as ResilienceDecorator;
}

function onMethod<K extends LayerKey>(
  target: Function,
  ctx: ClassMethodDecoratorContext,
  key: K,
  value: Layer[K],
): Function | undefined {
  if (ctx.static)
    throw new TypeError(
      `${LABEL[key]} can't be used on static method ${String(ctx.name)}: resilience applies to instance methods`,
    );
  const existing = sites.get(target);
  if (existing) {
    if (key in existing.layer)
      throw new TypeError(`${LABEL[key]} is applied twice to ${String(ctx.name)}`);
    existing.layer[key] = value;
    return undefined; // keep the one wrapper
  }
  const site: Site = {
    key: ctx.name,
    original: target as Site['original'],
    layer: { [key]: value },
    cache: new WeakMap(),
  };
  const wrapper = wrap(site);
  ctx.addInitializer(function (this: unknown) {
    // Built by the container: remember which app it belongs to.
    const ref = currentModuleRef();
    if (ref) instanceRefs.set(this as object, ref);
  });
  return wrapper;
}

function wrap(site: Site): Function {
  const wrapper = function (this: object, ...args: unknown[]): unknown {
    return call(site, this, args);
  };
  Object.defineProperty(wrapper, 'name', { value: site.original.name });
  Object.defineProperty(wrapper, 'length', { value: site.original.length });
  sites.set(wrapper, site);
  site.wrapper = wrapper;
  return wrapper;
}

/**
 * Wraps the handlers of `cls` (own and inherited) that have no resilient wrapper yet, on its
 * own prototype, so its class-level decorators (and its parents') reach them: handlers it
 * adds and handlers it overrides without decorators.
 */
function wrapHandlers(cls: Function, keys = handlerKeys(cls)): void {
  const proto = cls.prototype as Record<string | symbol, unknown>;
  for (const k of keys) {
    const fn = proto[k];
    if (typeof fn !== 'function' || sites.has(fn)) continue;
    const site: Site = {
      key: k,
      original: fn as Site['original'],
      layer: {},
      cache: new WeakMap(),
    };
    Object.defineProperty(proto, k, {
      value: wrap(site),
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
}

/** @internal Some class in the chain has a class-level resilience decorator. */
export function hasClassLayer(cls: Function): boolean {
  let meta = (cls as { [Symbol.metadata]?: DecoratorMetadataObject | null })[Symbol.metadata];
  for (; meta; meta = Object.getPrototypeOf(meta) as DecoratorMetadataObject | null) {
    if (Object.hasOwn(meta, CLASS_LAYER)) return true;
  }
  return false;
}

/** @internal At boot: class-level decorators also reach a subclass's own and overriding handlers. */
export function wrapInheritedHandlers(cls: Function): void {
  if (hasClassLayer(cls)) wrapHandlers(cls);
}

/** Route, @SubscribeMessage and @Process handler names of a class (own and inherited). */
function handlerKeys(cls: Function): Set<string | symbol> {
  const keys = new Set<string | symbol>();
  for (const sym of [ROUTES, MESSAGES, PROCESS]) {
    for (const d of readMeta<Array<{ key: string | symbol }>>(cls, sym) ?? []) keys.add(d.key);
  }
  if (
    readMeta(cls, PROCESSOR) &&
    typeof (cls.prototype as Record<string, unknown>).process === 'function'
  )
    keys.add('process');
  return keys;
}

function onClass<K extends LayerKey>(
  cls: Function,
  ctx: ClassDecoratorContext,
  key: K,
  value: Layer[K],
): void {
  if (key === 'fallback')
    throw new TypeError(`@Fallback applies to methods: put it on the handler of ${cls.name}`);
  const meta = ctx.metadata;
  if (!Object.hasOwn(meta, CLASS_LAYER)) meta[CLASS_LAYER] = {};
  const layer = meta[CLASS_LAYER] as Layer;
  if (key in layer) throw new TypeError(`${LABEL[key]} is applied twice to class ${cls.name}`);
  layer[key] = value;
  // After every class decorator (@Processor may come after this one): wrap the handlers.
  ctx.addInitializer(() => {
    const keys = handlerKeys(cls);
    if (keys.size === 0)
      throw new TypeError(
        `${LABEL[key]} on class ${cls.name}: it has no route, @SubscribeMessage or @Process handler. ` +
          'On other classes, decorate the methods',
      );
    wrapHandlers(cls, keys);
  });
}

/**
 * Retry failed calls (Nest's `@Retry()`): `attempts` in all (default 3), with exponential
 * backoff and jitter. On HTTP routes only GET, HEAD and OPTIONS are retried unless
 * `idempotent: true`. `@Retry(false)` turns off a retry from the class or a preset.
 */
export function Retry(options: RetryOptions | false = {}): ResilienceDecorator {
  if (options !== false) resolveRetry(options, {}, '@Retry');
  return decorator('retry', options);
}

/**
 * Give each attempt at most `duration` (`'1.5s'`, `500`): its AbortSignal is aborted and the
 * call fails with TimeoutError (504 on HTTP). Without an argument: the preset's timeout, then
 * `defaults.timeout`, then 5 s. `@Timeout(false)` turns off an inherited one.
 */
export function Timeout(duration?: Duration | false): ResilienceDecorator {
  if (duration !== undefined && duration !== false) resolveTimeout(duration, '@Timeout');
  return decorator('timeout', duration ?? null);
}

/**
 * Stop calling a failing dependency (Nest's `@CircuitBreaker()`): once `failureRateThreshold`%
 * of the window's calls fail (with at least `minimumCalls`), calls fail fast with
 * CircuitOpenError (503 + Retry-After) for `openDuration`, then probes decide.
 */
export function CircuitBreaker(options: CircuitBreakerOptions | false = {}): ResilienceDecorator {
  if (options !== false) resolveBreaker(options, {}, 'x', '@CircuitBreaker', true);
  return decorator('circuitBreaker', options);
}

/** Cap concurrent calls (Nest's `@Bulkhead()`); the rest queue or fail with BulkheadFullError (503). */
export function Bulkhead(options: BulkheadOptions | false = {}): ResilienceDecorator {
  if (options !== false) resolveBulkhead(options, {}, 'x', '@Bulkhead');
  return decorator('bulkhead', options);
}

/** Apply a preset from `ResilienceModule.forRoot({ presets })`; decorators on the method win per stage. */
export function Resilience(preset: string): ResilienceDecorator {
  if (typeof preset !== 'string' || preset === '')
    throw new TypeError('@Resilience: preset name must be a non-empty string');
  return decorator('preset', preset);
}

type MethodDecorator<This, A extends unknown[], R> = (
  value: AsyncMethod<This, A, R>,
  ctx: ClassMethodDecoratorContext<This, AsyncMethod<This, A, R>>,
) => void;

/**
 * Answer with something else when the call still fails after every other stage (it is the
 * outermost one, so it also sees open breakers and full bulkheads). Give a method name of the
 * same class, called as `this[name](error, ...args)`, or a function called the same way.
 *
 *   @Fallback('cachedRates') @Retry()
 *   async rates(currency: string) { ... }
 *   cachedRates(error: unknown, currency: string) { return this.cache.get(currency); }
 */
export function Fallback<const K extends string | symbol>(
  method: K,
  options?: FallbackOptions,
): <This extends { [P in K]: (error: unknown, ...args: A) => unknown }, A extends unknown[], R>(
  value: AsyncMethod<This, A, R>,
  ctx: ClassMethodDecoratorContext<This, AsyncMethod<This, A, R>>,
) => void;
export function Fallback<A extends unknown[], R, This = unknown>(
  fn: (this: This, error: unknown, ...args: A) => R | PromiseLike<R>,
  options?: FallbackOptions,
): MethodDecorator<This, A, R>;
export function Fallback(
  target: string | symbol | Function,
  options: FallbackOptions = {},
): unknown {
  if (typeof target !== 'string' && typeof target !== 'symbol' && typeof target !== 'function')
    throw new TypeError('@Fallback: expected a method name or a function');
  if (options.handleIf !== undefined && typeof options.handleIf !== 'function')
    throw new TypeError('@Fallback: handleIf must be a function');
  return decorator('fallback', {
    target: target as string | symbol | FallbackFn,
    handleIf: options.handleIf,
  });
}

// ------------------------------------------------------------------ resolution

function classLayer(ctor: Function): Layer {
  const chain: Layer[] = [];
  let meta = (ctor as { [Symbol.metadata]?: DecoratorMetadataObject | null })[Symbol.metadata];
  while (meta) {
    if (Object.hasOwn(meta, CLASS_LAYER)) chain.unshift(meta[CLASS_LAYER] as Layer);
    meta = Object.getPrototypeOf(meta) as DecoratorMetadataObject | null;
  }
  return Object.assign({}, ...chain) as Layer;
}

function kindOf(ctor: Function, key: string | symbol): Kind {
  const has = (sym: symbol) =>
    (readMeta<Array<{ key: string | symbol }>>(ctor, sym) ?? []).some((d) => d.key === key);
  if (has(ROUTES)) return 'http';
  if (readMeta(ctor, GATEWAY) && has(MESSAGES)) return 'ws';
  if (readMeta(ctor, PROCESSOR) && (has(PROCESS) || key === 'process')) return 'queue';
  return 'method';
}

/** @internal Resolve (and cache) what a decorated method does for one app and class. */
export function resolveSite(site: Site, svc: ResilienceService, ctor: Function): ResolvedSite {
  let perSvc = site.cache.get(svc);
  if (!perSvc) site.cache.set(svc, (perSvc = new Map()));
  let r = perSvc.get(ctor);
  if (!r) perSvc.set(ctor, (r = buildSite(site, svc, ctor)));
  return r;
}

/** Class names used in sources and state names, unique per app ('Client', then 'Client#2'). */
const labels = new WeakMap<
  ResilienceService,
  { byClass: WeakMap<Function, string>; used: Map<string, number> }
>();

function labelOf(svc: ResilienceService, cls: Function): string {
  let l = labels.get(svc);
  if (!l) labels.set(svc, (l = { byClass: new WeakMap(), used: new Map() }));
  let label = l.byClass.get(cls);
  if (label === undefined) {
    const base = cls.name || '(anonymous)';
    const n = (l.used.get(base) ?? 0) + 1;
    l.used.set(base, n);
    label = n === 1 ? base : `${base}#${n}`;
    l.byClass.set(cls, label);
  }
  return label;
}

/**
 * The class a call resolves against: the instance's, when this wrapper is what the instance
 * has under that name (its own method, or an inherited one), else the class that declares the
 * wrapper (a `super.method()` call from an override), so the two get separate state.
 */
function classFor(site: Site, ctor: Function): Function {
  const proto = ctor.prototype as Record<string | symbol, unknown> | undefined;
  if (!proto || proto[site.key] === site.wrapper) return ctor;
  if (!site.declaring) {
    for (let p: object | null = proto; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      if (Object.getOwnPropertyDescriptor(p, site.key)?.value === site.wrapper) {
        site.declaring = (p as { constructor: Function }).constructor;
        break;
      }
    }
  }
  return site.declaring ?? ctor;
}

function buildSite(
  site: Site,
  svc: ResilienceService,
  ctor: Function,
  nested = false,
): ResolvedSite {
  const source = `${labelOf(svc, ctor)}.${String(site.key)}`;
  const m = site.layer;
  const layered = hasClassLayer(ctor);
  const c = nested ? {} : classLayer(ctor);
  const presetName = m.preset ?? c.preset;
  let preset: PolicyOptions | undefined;
  if (presetName !== undefined) {
    preset = svc.options.presets[presetName];
    if (!preset) throw new Error(`${svc.unknownPreset(presetName)}, used by ${source}`);
  }
  // Per stage: the method's decorator, else the class's, else the preset.
  const pick = <K extends 'retry' | 'timeout' | 'circuitBreaker' | 'bulkhead'>(k: K) => {
    if (k in m) return { value: m[k], fromDecorator: true };
    if (k in c) return { value: c[k], fromDecorator: true };
    if (preset && k in preset) return { value: preset[k], fromDecorator: false };
    return undefined;
  };
  const retry = pick('retry');
  const timeout = pick('timeout');
  const breaker = pick('circuitBreaker');
  const bulkhead = pick('bulkhead');
  let timeoutValue = timeout?.value;
  if (timeoutValue === null) {
    const fromPreset = preset?.timeout;
    timeoutValue = fromPreset || svc.options.defaults.timeout || 5000;
  }
  const options: PolicyOptions = {
    retry: retry?.value || undefined,
    timeout: timeoutValue ?? undefined,
    circuitBreaker: breaker?.value || undefined,
    bulkhead: bulkhead?.value || undefined,
    outboundRateLimit: preset?.outboundRateLimit || undefined,
  };
  // Stateful stages from a preset share its state; a decorator's get the method's own.
  const nameOf = (p: { fromDecorator: boolean } | undefined) =>
    p && !p.fromDecorator ? presetName! : source;
  const withRetry = svc.stagesFor(options, presetName ?? source, {
    circuitBreaker: nameOf(breaker),
    bulkhead: nameOf(bulkhead),
    outboundRateLimit: presetName ?? source,
  });
  const fallback = m.fallback;
  if (fallback && typeof fallback.target !== 'function') {
    const fn = (ctor.prototype as Record<string | symbol, unknown>)[fallback.target];
    if (typeof fn !== 'function')
      throw new TypeError(
        `@Fallback(${String(fallback.target)}) on ${source}: ${ctor.name} has no method ${String(fallback.target)}`,
      );
  }
  const withoutRetry = { ...withRetry, retry: undefined };
  const kind = kindOf(ctor, site.key);
  if (
    !nested &&
    kind === 'http' &&
    retry?.fromDecorator &&
    retry.value &&
    !retry.value.idempotent
  ) {
    const methods = (readMeta<Array<{ key: string | symbol; method: string }>>(ctor, ROUTES) ?? [])
      .filter((d) => d.key === site.key)
      .map((d) => d.method);
    if (methods.length > 0 && !methods.some((method) => SAFE_METHODS.has(method))) {
      svc.options.logger?.warn(
        `@Retry on ${source} (${methods.join(', ')}) is skipped: only GET, HEAD and OPTIONS are ` +
          'retried. Use @Retry({ idempotent: true }) if running it twice is safe',
      );
    }
  }
  return {
    kind,
    source,
    withRetry,
    withoutRetry,
    retryFromDecorator: retry?.fromDecorator === true,
    idempotent: retry?.value ? retry.value.idempotent === true : false,
    fallback,
    empty: !hasStages(withRetry) && !fallback,
    layered,
  };
}

// ------------------------------------------------------------- nested calls

/*
 * An override that calls `super.method()` enters a second wrapper for the same key. Both
 * resolve the same class-level layer, so a class @Retry would multiply (3 x 3 runs) and a
 * class breaker would record each call twice. Calls through a layered wrapper are tracked on
 * a stack while the method runs synchronously, so a super call made before the override's
 * first await (`return super.x(ctx)`) skips the class layer. One made after an await isn't
 * seen: without AsyncLocalStorage nothing ties it to the outer call.
 */
type Entry = { self: object; key: string | symbol };
const syncStack: Entry[] = [];

function isNested(self: object, key: string | symbol): boolean {
  for (const e of syncStack) if (e.self === self && e.key === key) return true;
  return false;
}

function tracked(entry: Entry, fn: () => unknown): unknown {
  syncStack.push(entry);
  try {
    return fn();
  } finally {
    syncStack.pop();
  }
}

/** @internal Resolve every decorated method a class has (own and inherited), so bad config fails at boot. */
export function checkClass(ctor: Function, svc: ResilienceService): void {
  const seen = new Set<string | symbol>();
  for (
    let proto = ctor.prototype as object | null;
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto) as object | null
  ) {
    for (const k of Reflect.ownKeys(proto)) {
      if (seen.has(k)) continue;
      seen.add(k);
      const fn = Object.getOwnPropertyDescriptor(proto, k)?.value;
      const site = typeof fn === 'function' ? sites.get(fn) : undefined;
      if (site) resolveSite(site, svc, classFor(site, ctor));
    }
  }
}

// ------------------------------------------------------------------------ call

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The handler read the raw body (`ctx.req.json()`), not through ctx.readBody()/formData(). */
function rawBodyConsumed(ctx: Context): boolean {
  return ctx.req.bodyUsed && !ctx.bodyCached;
}

function call(site: Site, self: object, args: unknown[]): unknown {
  const svc = serviceFor(self);
  const ctor = classFor(site, (self as { constructor: Function }).constructor);
  let r = resolveSite(site, svc, ctor);
  const first = args[0];
  if (r.layered && syncStack.length > 0 && isNested(self, site.key)) {
    r = r.nested ??= buildSite(site, svc, ctor, true);
    // Nothing of its own: run inside the outer call's attempt.
    if (r.empty) return site.original.apply(self, args);
  }
  const method = site.original;
  // Only classes with a class-level layer track calls (see isNested).
  const entry: Entry | undefined = r.layered ? { self, key: site.key } : undefined;
  const apply = (a: unknown[]) =>
    entry ? tracked(entry, () => method.apply(self, a)) : method.apply(self, a);

  let retry: boolean;
  let parent: AbortSignal | undefined;
  let signalAt = -1;
  if (r.kind === 'http' && first instanceof Context) {
    parent = first.signal;
    retry = r.idempotent || SAFE_METHODS.has(first.req.method);
  } else if (r.kind === 'ws') {
    retry = r.retryFromDecorator;
  } else if (r.kind === 'queue') {
    retry = r.retryFromDecorator;
    if (args[2] instanceof AbortSignal) signalAt = 2;
  } else {
    retry = true;
    if (args.length > 0 && args[args.length - 1] instanceof AbortSignal) signalAt = args.length - 1;
  }
  if (signalAt !== -1) parent = args[signalAt] as AbortSignal;
  const stages = retry ? r.withRetry : r.withoutRetry;
  if (r.empty || (!r.fallback && !hasStages(stages))) {
    // Nothing to apply (e.g. @Timeout(false) under a class-level @Timeout, or a POST route's
    // skipped @Retry): call it as is, still as attempt 1 with the caller's signal.
    return invoke(() => apply(args), {
      signal: parent ?? NEVER,
      attempt: 1,
      source: r.source,
    });
  }
  const run = (attempt: AttemptContext) => {
    if (signalAt === -1 || attempt.signal === parent) return apply(args);
    // The caller's signal slot gets the attempt's signal (it follows the caller's too).
    const copy = args.slice();
    copy[signalAt] = attempt.signal;
    return apply(copy);
  };

  // A retried route handler must read the body through ctx.readBody()/formData() (cached);
  // one that read ctx.req itself would fail with "Body already used", so keep its own error.
  // Only the handler's own read counts: a guard may have read ctx.req before (a webhook
  // signature check), and the handler doesn't need the body again.
  const canRetry =
    stages.retry && r.kind === 'http' && first instanceof Context && !rawBodyConsumed(first)
      ? () => {
          if (!rawBodyConsumed(first)) return true;
          if (!site.warnedBody) {
            site.warnedBody = true;
            svc.options.logger?.warn(
              `${r.source} read the request body from ctx.req, so it can't be retried: ` +
                'read it with ctx.readBody() or ctx.formData()',
            );
          }
          return false;
        }
      : undefined;
  let out = runStages(stages, svc.hooks, run, parent, r.source, canRetry);
  const fallback = r.fallback;
  if (fallback) {
    out = out.catch((error: unknown) => {
      if (!shouldFallBack(error, fallback.handleIf, parent)) throw error;
      svc.hooks.emit({ type: 'fallback', policy: stages.label, source: r.source, error });
      const fn =
        typeof fallback.target === 'function'
          ? fallback.target
          : ((self as Record<string | symbol, unknown>)[fallback.target] as FallbackFn);
      return Reflect.apply(fn, self, [error, ...args]);
    });
  }
  if (r.kind === 'ws' && svc.options.mapErrors) {
    // Gateways answer HttpExceptions with an `exception` event (not a logged 500).
    out = out.catch((error: unknown) => {
      throw toHttpException(error) ?? error;
    });
  }
  return out;
}

const NEVER = new AbortController().signal;

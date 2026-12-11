import { readMeta } from '@bunavel/core/internal';
import type { Layer } from '../interfaces/layer.interface';
import type { PolicyOptions } from '../interfaces/policy-options.interface';
import type { ResolvedSite, Site } from '../interfaces/site.interface';
import {
  CLASS_LAYER,
  GATEWAY,
  MESSAGES,
  PROCESS,
  PROCESSOR,
  ROUTES,
  SAFE_METHODS,
} from '../resilience.constants';
import type { ResilienceService } from '../resilience.service';
import type { Kind } from '../resilience.types';
import { hasClassLayer } from '../utils/has-class-layer';
import { hasStages } from '../utils/has-stages';
import { sites } from './site.registry';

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
export function classFor(site: Site, ctor: Function): Function {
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

export function buildSite(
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

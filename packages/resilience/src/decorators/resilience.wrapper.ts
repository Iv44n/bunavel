import { currentModuleRef, wantHandlerMarks } from '@bunavel/core/internal';
import type { ResilienceDecorator } from '../interfaces/resilience-decorator.interface';
import type { Layer, LayerKey } from '../interfaces/layer.interface';
import type { Site } from '../interfaces/site.interface';
import { CLASS_LAYER, LABEL } from '../resilience.constants';
import { handlerKeys } from '../utils/handler-keys';
import { hasClassLayer } from '../utils/has-class-layer';
import { call } from './site.call';
import { instanceRefs, sites } from './site.registry';

export function decorator<K extends LayerKey>(key: K, value: Layer[K]): ResilienceDecorator {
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
  // Pipelines tell it when they call it as a handler (see site.call's isHandler).
  wantHandlerMarks();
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

/** @internal At boot: class-level decorators also reach a subclass's own and overriding handlers. */
export function wrapInheritedHandlers(cls: Function): void {
  if (hasClassLayer(cls)) wrapHandlers(cls);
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
